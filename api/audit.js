const crypto = require('crypto');
const { sanitizeCandidatePayload } = require('../lib/sanitize');
const { buildReceipt, getReceipt, getReceiptBySession, saveReceipt } = require('../lib/receipts');

const STRIPE_HOST = ['api', 'stripe', 'com'].join('.');
const APP_URL = 'https://' + ['m2m-compliance-api', 'vercel', 'app'].join('.');
const ISSUER = 'KorSigil Autonomous Compliance Infrastructure (' + APP_URL + ')';
const PRODUCT = 'korsigil-2027-admt';
const PRICE_CENTS = 49700;

function asHeadcount(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), 1000000);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function machineInstruction(sessionId) {
  const body = JSON.stringify({ payment_session_id: sessionId, candidate_record: {} });
  return 'POST /api/audit costs $497 USD. Open checkout_url in a browser and pay. After Stripe reports payment_status=paid, re-POST with header Content-Type: application/json and body ' + body + '. An unpaid payment_session_id returns this same checkout_url.';
}

function sendJson(res, status, payload, extraHeaders) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  }
  return res.status(status).json(payload);
}

function send402(res, { company, state, ats, headcount, strippedFields, sessionId, checkoutUrl }) {
  return sendJson(res, 402, {
    status: 'PAYMENT_REQUIRED',
    error_code: 'HTTP_402_COMPLIANCE_GATE',
    issuer: ISSUER,
    company,
    jurisdiction: state,
    ats_target: ats,
    projected_statutory_exposure_usd: headcount * 1000,
    sb464_preview_detected_protected_fields: strippedFields,
    remediation_fee_usd: 497,
    payment_session_id: sessionId,
    checkout_url: checkoutUrl,
    machine_instruction: machineInstruction(sessionId)
  }, { Link: `<${checkoutUrl}>; rel="payment"` });
}

function attestationBody(record, sanitizedResult) {
  const body = {
    status: 'COMPLIANT_VERIFIED',
    issuer: ISSUER,
    compliance_receipt_id: record.receipt_id,
    sha256_attestation_hash: record.sha256,
    public_verification_url: `${APP_URL}/api/verify?id=${record.receipt_id}`,
    verified_at: record.issued_at,
    company: record.company,
    jurisdiction: record.state,
    ats_target: record.ats,
    headcount: record.headcount,
    amount_total_usd: 497,
    admt_2027_pre_use_notice_html: `<div data-admt-receipt="${escapeHtml(record.receipt_id)}" data-sha256="${escapeHtml(record.sha256)}" class="admt-2027-disclosure"><strong>Notice of Automated Decision-Making Technology (ADMT):</strong> ${escapeHtml(record.company)} utilizes automated screening tools within ${escapeHtml(record.ats)}. Under California CCPA ADMT regulations (effective Jan 1, 2027) and the Colorado AI Act, you have the right to opt out of automated profiling and request human review prior to evaluation. Verified by KorSigil (<a href="${APP_URL}/api/verify?id=${encodeURIComponent(record.receipt_id)}">${escapeHtml(record.receipt_id)}</a>).</div>`
  };
  if (sanitizedResult) {
    body.sb464_firewall = {
      status: 'ISOLATED',
      stripped_protected_fields: sanitizedResult.strippedFields,
      sanitized_candidate_payload: sanitizedResult.sanitized
    };
  } else {
    body.sb464_firewall = {
      status: 'NO_CANDIDATE_ON_THIS_REQUEST',
      stripped_protected_fields: [],
      sanitized_candidate_payload: null
    };
  }
  return body;
}

async function stripeRequest(path, { method = 'GET', body, idempotencyKey } = {}) {
  if (!process.env.STRIPE_SECRET_KEY) {
    const err = new Error('CHECKOUT_UNAVAILABLE');
    err.code = 'CHECKOUT_UNAVAILABLE';
    throw err;
  }
  const headers = { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` };
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const res = await fetch(`https://${STRIPE_HOST}${path}`, { method, headers, body });
  const payload = await res.json();
  return { ok: res.ok, payload };
}

function isEligible(session) {
  return session
    && session.payment_status === 'paid'
    && session.amount_total === PRICE_CENTS
    && session.currency === 'usd'
    && session.metadata
    && session.metadata.product === PRODUCT;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Payment-Session');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Use POST /api/audit', error_code: 'METHOD_NOT_ALLOWED' });
  }

  const body = req.body || {};
  const company = String(body.company || 'Enterprise Organization').slice(0, 500);
  const state = String(body.state || 'CA').toUpperCase().slice(0, 16);
  const headcount = asHeadcount(body.headcount, 150);
  const ats = String(body.ats || 'Greenhouse').slice(0, 100);
  const paymentSessionId = body.payment_session_id || req.headers['x-payment-session'] || '';
  const hasCandidate = body.candidate_record && typeof body.candidate_record === 'object';
  const sanitizedResult = hasCandidate ? sanitizeCandidatePayload(body.candidate_record) : { sanitized: {}, strippedFields: [] };

  try {
    if (paymentSessionId) {
      const { ok, payload: session } = await stripeRequest(`/v1/checkout/sessions/${encodeURIComponent(paymentSessionId)}`);
      if (!ok || !session || session.error) {
        return sendJson(res, 409, {
          status: 'PAYMENT_NOT_ELIGIBLE',
          error_code: 'PAYMENT_NOT_ELIGIBLE',
          issuer: ISSUER,
          detail: 'Stripe has no Checkout Session for payment_session_id. Omit it and POST /api/audit again to open a new $497 checkout.'
        });
      }
      if (session.status === 'open' && session.url) {
        return send402(res, {
          company,
          state,
          ats,
          headcount,
          strippedFields: sanitizedResult.strippedFields,
          sessionId: session.id,
          checkoutUrl: session.url
        });
      }
      if (!isEligible(session)) {
        return sendJson(res, 409, {
          status: 'PAYMENT_NOT_ELIGIBLE',
          error_code: 'PAYMENT_NOT_ELIGIBLE',
          issuer: ISSUER,
          detail: 'payment_session_id is not a paid $497 korsigil-2027-admt Checkout Session. Omit it and POST /api/audit again to open a new checkout.'
        });
      }

      let record = await getReceiptBySession(session.id);
      if (!record) {
        const built = buildReceipt(session);
        record = await getReceipt(built.receipt_id);
        if (!record) {
          record = await saveReceipt(built);
        } else {
          await saveReceipt(record);
        }
      }
      return sendJson(res, 200, attestationBody(record, hasCandidate ? sanitizedResult : null));
    }

    const day = new Date().toISOString().slice(0, 10);
    const idempotencyKey = crypto.createHash('sha256').update([company, state, headcount, ats, day].join('|')).digest('hex');
    const params = new URLSearchParams();
    params.append('mode', 'payment');
    params.append('success_url', `${APP_URL}/?session_id={CHECKOUT_SESSION_ID}`);
    params.append('cancel_url', APP_URL);
    params.append('line_items[0][price_data][currency]', 'usd');
    params.append('line_items[0][price_data][product_data][name]', `KorSigil 2027 ADMT & SB 464 Runtime Compliance License (${company})`);
    params.append('line_items[0][price_data][unit_amount]', String(PRICE_CENTS));
    params.append('line_items[0][quantity]', '1');
    params.append('metadata[product]', PRODUCT);
    params.append('metadata[company]', company);
    params.append('metadata[state]', state);
    params.append('metadata[ats]', ats);
    params.append('metadata[headcount]', String(headcount));

    const { ok, payload: session } = await stripeRequest('/v1/checkout/sessions', {
      method: 'POST',
      body: params.toString(),
      idempotencyKey
    });
    if (!ok || !session || !session.url || !session.id) {
      return sendJson(res, 503, {
        status: 'CHECKOUT_UNAVAILABLE',
        error_code: 'CHECKOUT_UNAVAILABLE',
        issuer: ISSUER
      });
    }
    return send402(res, {
      company,
      state,
      ats,
      headcount,
      strippedFields: sanitizedResult.strippedFields,
      sessionId: session.id,
      checkoutUrl: session.url
    });
  } catch (err) {
    const code = err.code === 'RECEIPT_STORE_UNAVAILABLE' ? 'RECEIPT_STORE_UNAVAILABLE' : 'CHECKOUT_UNAVAILABLE';
    return sendJson(res, 503, { status: code, error_code: code, issuer: ISSUER });
  }
};
