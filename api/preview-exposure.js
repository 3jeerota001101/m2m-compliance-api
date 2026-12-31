const crypto = require('crypto');
const { APP_URL, ISSUER } = require('../lib/canonical');
const { redis } = require('../lib/kv');
const { riskAssessment } = require('../lib/risk');
const { normalizeState } = require('../lib/jurisdictions');
const { withLegalNotice, ILLUSTRATIVE_PENALTY } = require('../lib/legal');
const { paymentRequirements, machineInstruction, priceUsdc, screenPriceUsdc } = require('../lib/payment');
const { stripeM2mChallenge, stripeSecret, stripeRequest } = require('../lib/stripe');
const { PLANS, planPriceId } = require('../lib/plans');

const DAILY_LIMIT = 5;

function asHeadcount(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), 1000000);
}

function sendJson(res, status, payload) {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.status(status).json(withLegalNotice(payload));
}

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const realIp = String(req.headers['x-real-ip'] || '').trim();
  return forwarded || realIp || 'unknown';
}

function checklistFor(state) {
  const items = {
    CA: [
      { id: 'ca_admt_pre_use_notice', label: 'California CCPA ADMT pre-use notice for applicants', status: 'missing_until_audit' },
      { id: 'ca_admt_opt_out', label: 'ADMT opt-out and human review instructions', status: 'missing_until_audit' },
      { id: 'sb464_isolation', label: 'SB 464 demographic isolation before ATS scoring', status: 'missing_until_audit' }
    ],
    CO: [
      { id: 'co_ai_act_notice', label: 'Colorado AI Act SB 24-205 high-risk employment disclosure', status: 'missing_until_audit' },
      { id: 'co_human_review', label: 'Colorado applicant explanation and human review path', status: 'missing_until_audit' },
      { id: 'sb464_isolation', label: 'SB 464 demographic isolation before ATS scoring', status: 'missing_until_audit' }
    ],
    NYC: [
      { id: 'nyc_ll144_notice', label: 'NYC Local Law 144 AEDT candidate notice', status: 'missing_until_audit' },
      { id: 'nyc_bias_audit', label: 'NYC AEDT bias-audit availability notice', status: 'missing_until_audit' }
    ],
    IL: [
      { id: 'il_ai_notice', label: 'Illinois 820 ILCS 42 / HB 3773 AI employment notice', status: 'missing_until_audit' }
    ],
    EU: [
      { id: 'eu_annex_iii', label: 'EU AI Act Annex III recruitment transparency notice', status: 'missing_until_audit' }
    ]
  };
  if (state === 'MULTI') return [...items.CA, ...items.CO, ...items.NYC, ...items.IL, ...items.EU];
  return items[state] || items.CA;
}

async function enforceRateLimit(ip) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `preview:${ip}:${day}`;
  const incr = await redis(['INCR', key]);
  const count = Number(incr.result) || 0;
  if (count === 1) await redis(['EXPIRE', key, 90000]);
  return { allowed: count <= DAILY_LIMIT, count, remaining: Math.max(DAILY_LIMIT - count, 0) };
}

async function createCheckout(plan, ctx) {
  if (!stripeSecret()) return null;
  const params = new URLSearchParams();
  params.append('mode', plan.mode);
  params.append('success_url', `${APP_URL}/?session_id={CHECKOUT_SESSION_ID}&plan=${plan.id}`);
  params.append('cancel_url', APP_URL);
  const priceId = planPriceId(plan);
  if (priceId) {
    params.append('line_items[0][price]', priceId);
    params.append('line_items[0][quantity]', '1');
  } else {
    params.append('line_items[0][price_data][currency]', 'usd');
    params.append('line_items[0][price_data][product_data][name]', `KorSigil ${plan.name} (${ctx.company})`);
    params.append('line_items[0][price_data][unit_amount]', String(plan.amountCents));
    params.append('line_items[0][quantity]', '1');
  }
  params.append('metadata[plan]', plan.id);
  params.append('metadata[product]', plan.product);
  params.append('metadata[company]', ctx.company);
  params.append('metadata[state]', ctx.state);
  params.append('metadata[ats]', ctx.ats);
  params.append('metadata[headcount]', String(ctx.headcount));
  params.append('metadata[credits]', String(plan.audits));
  params.append('metadata[screens]', String(plan.screens));
  const { ok, payload } = await stripeRequest('/v1/checkout/sessions', {
    method: 'POST',
    body: params.toString(),
    idempotencyKey: crypto.randomUUID()
  });
  if (!ok || !payload || !payload.url) return null;
  return payload;
}

function paymentBlock(tier, checkout) {
  const amount = tier === 'screen' ? screenPriceUsdc() : priceUsdc();
  const requirements = paymentRequirements(amount);
  const path = tier === 'screen' ? '/api/screen-candidate' : '/api/audit';
  return {
    price_usd: tier === 'screen' ? 9 : 497,
    price_usdc: amount,
    endpoint: `POST ${APP_URL}${path}`,
    mcp: tier === 'audit' ? `${APP_URL}/api/mcp` : undefined,
    checkout_url: checkout ? checkout.url : null,
    payment_session_id: checkout ? checkout.id : null,
    x402: {
      accepts: requirements.accepts,
      recipient: requirements.payTo || null,
      retry_header: 'X-Payment-Proof'
    },
    stripe_m2m: stripeM2mChallenge(tier),
    machine_instruction: machineInstruction({
      amount,
      amountCents: tier === 'screen' ? 900 : 49700,
      path
    })
  };
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error_code: 'METHOD_NOT_ALLOWED', detail: 'Use POST /api/preview-exposure', issuer: ISSUER });
  }

  const body = req.body || {};
  const ctx = {
    company: String(body.company || '').trim().slice(0, 500),
    state: normalizeState(body.state || 'CA'),
    headcount: asHeadcount(body.headcount, 150),
    ats: String(body.ats || 'Greenhouse').trim().slice(0, 100)
  };
  if (!ctx.company) {
    return sendJson(res, 400, {
      status: 'COMPANY_REQUIRED',
      error_code: 'COMPANY_REQUIRED',
      issuer: ISSUER,
      detail: 'Send company, state, headcount, and ats.'
    });
  }

  try {
    const limit = await enforceRateLimit(clientIp(req));
    res.setHeader('X-RateLimit-Limit', String(DAILY_LIMIT));
    res.setHeader('X-RateLimit-Remaining', String(limit.remaining));
    if (!limit.allowed) {
      return sendJson(res, 429, {
        status: 'RATE_LIMITED',
        error_code: 'RATE_LIMITED',
        issuer: ISSUER,
        detail: 'Free preview is limited to 5 calls per day per IP.',
        retry_after_utc_day: true
      });
    }
  } catch (_) {
    return sendJson(res, 503, { status: 'RECEIPT_STORE_UNAVAILABLE', error_code: 'RECEIPT_STORE_UNAVAILABLE', issuer: ISSUER });
  }

  let auditCheckout = null;
  let screenCheckout = null;
  try { auditCheckout = await createCheckout(PLANS.audit, ctx); } catch (_) { auditCheckout = null; }
  try { screenCheckout = await createCheckout(PLANS.screen, ctx); } catch (_) { screenCheckout = null; }

  const assessment = riskAssessment(ctx.headcount, 497);
  return sendJson(res, 200, {
    status: 'PREVIEW',
    issuer: ISSUER,
    free: true,
    company: ctx.company,
    jurisdiction: ctx.state,
    ats_target: ctx.ats,
    headcount: ctx.headcount,
    statutory_exposure_benchmark: ILLUSTRATIVE_PENALTY,
    risk_assessment: assessment,
    projected_statutory_exposure_usd: assessment.projected_statutory_exposure_usd,
    missing_checklist: checklistFor(ctx.state),
    next_step: {
      message: 'This free preview does not issue a receipt. Settle the $9 candidate screen or the $497 full audit to continue.',
      homepage_check: APP_URL,
      screen: paymentBlock('screen', screenCheckout),
      audit: paymentBlock('audit', auditCheckout)
    }
  });
};
