const crypto = require('crypto');
const { sanitizeCandidatePayload } = require('../lib/sanitize');
const { buildReceipt, buildReceiptFromPayment, getReceipt, getReceiptBySession, saveReceipt } = require('../lib/receipts');
const {
  priceUsdc,
  paymentRequirements,
  machineInstruction,
  readBearer,
  readPaymentProof,
  verifyUsdcPayment,
  claimTxHash,
  releaseTxHash,
  lookupApiKey,
  decrementCredit,
  refundCredit,
  provisionStripeApiKey
} = require('../lib/payment');

const STRIPE_HOST = ['api', 'stripe', 'com'].join('.');
const { APP_URL, ISSUER } = require('../lib/canonical');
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

function sendJson(res, status, payload, extraHeaders) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  }
  return res.status(status).json(payload);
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
    price_usdc: priceUsdc(),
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

async function issueReceipt(paymentId, ctx) {
  const existing = await getReceiptBySession(paymentId);
  if (existing) return existing;
  const built = buildReceiptFromPayment({
    paymentId,
    company: ctx.company,
    state: ctx.state,
    ats: ctx.ats,
    headcount: ctx.headcount
  });
  const stored = await getReceipt(built.receipt_id);
  if (stored) {
    await saveReceipt(stored);
    return stored;
  }
  return saveReceipt(built);
}

function stripeSecret() {
  return String(process.env.STRIPE_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
}

async function stripeRequest(path, { method = 'GET', body, idempotencyKey } = {}) {
  const secret = stripeSecret();
  if (!secret) return { ok: false, payload: null };
  const headers = { Authorization: `Bearer ${secret}` };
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

async function createStripeCheckout(ctx) {
  if (!stripeSecret()) return null;
  const params = new URLSearchParams();
  params.append('mode', 'payment');
  params.append('success_url', `${APP_URL}/?session_id={CHECKOUT_SESSION_ID}`);
  params.append('cancel_url', APP_URL);
  params.append('line_items[0][price_data][currency]', 'usd');
  params.append('line_items[0][price_data][product_data][name]', `KorSigil 2027 ADMT & SB 464 Runtime Compliance License (${ctx.company})`);
  params.append('line_items[0][price_data][unit_amount]', String(PRICE_CENTS));
  params.append('line_items[0][quantity]', '1');
  params.append('metadata[product]', PRODUCT);
  params.append('metadata[company]', ctx.company);
  params.append('metadata[state]', ctx.state);
  params.append('metadata[ats]', ctx.ats);
  params.append('metadata[headcount]', String(ctx.headcount));
  params.append('metadata[credits]', '1');
  const { ok, payload } = await stripeRequest('/v1/checkout/sessions', {
    method: 'POST',
    body: params.toString(),
    idempotencyKey: crypto.randomUUID()
  });
  if (!ok || !payload || !payload.url || !payload.id) return null;
  if (payload.status && payload.status !== 'open') return null;
  return payload;
}

async function send402(res, ctx, extra) {
  const requirements = paymentRequirements();
  let checkout = extra?.checkout || null;
  if (!checkout) {
    try { checkout = await createStripeCheckout(ctx); } catch (_) { checkout = null; }
  }
  const payload = {
    status: 'PAYMENT_REQUIRED',
    error_code: extra?.error_code || 'HTTP_402_COMPLIANCE_GATE',
    issuer: ISSUER,
    company: ctx.company,
    jurisdiction: ctx.state,
    ats_target: ctx.ats,
    projected_statutory_exposure_usd: ctx.headcount * 1000,
    sb464_preview_detected_protected_fields: ctx.strippedFields,
    remediation_fee_usd: 497,
    price_usdc: requirements.amount,
    x402Version: 1,
    accepts: requirements.accepts,
    payment: {
      asset: 'USDC',
      amount: requirements.amount,
      decimals: 6,
      recipient: requirements.payTo || null,
      chains: [
        { name: 'base', chain_id: 8453, usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
        { name: 'polygon', chain_id: 137, usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359' }
      ],
      retry_header: 'X-Payment-Proof',
      api_key_header: 'Authorization: Bearer <API_KEY>'
    },
    payment_session_id: checkout ? checkout.id : null,
    checkout_url: checkout ? checkout.url : null,
    machine_instruction: machineInstruction(),
    detail: extra?.detail || undefined
  };
  const headers = {
    'PAYMENT-REQUIRED': Buffer.from(JSON.stringify({ x402Version: 1, accepts: requirements.accepts })).toString('base64'),
    'X-Payment-Asset': 'USDC',
    'X-Payment-Amount': requirements.amount
  };
  if (requirements.payTo) headers['X-Payment-Recipient'] = requirements.payTo;
  if (checkout) headers.Link = `<${checkout.url}>; rel="payment"`;
  return sendJson(res, 402, payload, headers);
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Payment-Session, X-Payment-Proof');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Use POST /api/audit', error_code: 'METHOD_NOT_ALLOWED' });
  }

  const body = req.body || {};
  const ctx = {
    company: String(body.company || 'Enterprise Organization').slice(0, 500),
    state: String(body.state || 'CA').toUpperCase().slice(0, 16),
    headcount: asHeadcount(body.headcount, 150),
    ats: String(body.ats || 'Greenhouse').slice(0, 100),
    strippedFields: []
  };
  const hasCandidate = body.candidate_record && typeof body.candidate_record === 'object';
  const sanitizedResult = hasCandidate ? sanitizeCandidatePayload(body.candidate_record) : { sanitized: {}, strippedFields: [] };
  ctx.strippedFields = sanitizedResult.strippedFields;

  const apiKey = readBearer(req) || String(body.api_key || '');
  const paymentProof = readPaymentProof(req) || String(body.payment_proof || '');
  const paymentSessionId = body.payment_session_id || req.headers['x-payment-session'] || '';

  try {
    if (apiKey) {
      const key = await lookupApiKey(apiKey);
      if (!key) {
        return sendJson(res, 401, { status: 'API_KEY_INVALID', error_code: 'API_KEY_INVALID', issuer: ISSUER });
      }
      if (key.credits < 1) {
        return send402(res, ctx, { error_code: 'API_KEY_NO_CREDITS', detail: 'API key has no audit credits remaining.' });
      }
      const remaining = await decrementCredit(key.id);
      if (remaining < 0) {
        return send402(res, ctx, { error_code: 'API_KEY_NO_CREDITS', detail: 'API key has no audit credits remaining.' });
      }
      try {
        const record = await issueReceipt(`apikey:${key.id}:${crypto.randomUUID()}`, ctx);
        return sendJson(res, 200, attestationBody(record, hasCandidate ? sanitizedResult : null), {
          'X-Credits-Remaining': String(remaining)
        });
      } catch (err) {
        await refundCredit(key.id);
        throw err;
      }
    }

    if (paymentProof) {
      let verified;
      try {
        verified = await verifyUsdcPayment(paymentProof);
      } catch (err) {
        if (err.code === 'CRYPTO_RAIL_UNAVAILABLE' || err.code === 'RPC_UNAVAILABLE') {
          return sendJson(res, 503, { status: err.code, error_code: err.code, issuer: ISSUER });
        }
        return send402(res, ctx, { error_code: err.code || 'PAYMENT_PROOF_INVALID', detail: err.message });
      }
      const claimed = await claimTxHash(verified.hash);
      if (!claimed) {
        return sendJson(res, 409, {
          status: 'PAYMENT_REPLAY',
          error_code: 'PAYMENT_REPLAY',
          issuer: ISSUER,
          detail: 'This transaction hash has already been used.'
        });
      }
      try {
        const record = await issueReceipt(`tx:${verified.hash}`, ctx);
        return sendJson(res, 200, attestationBody(record, hasCandidate ? sanitizedResult : null), {
          'X-Payment-Proof-Accepted': verified.hash
        });
      } catch (err) {
        await releaseTxHash(verified.hash);
        throw err;
      }
    }

    if (paymentSessionId) {
      const { ok, payload: session } = await stripeRequest(`/v1/checkout/sessions/${encodeURIComponent(paymentSessionId)}`);
      if (!ok || !session || session.error) {
        return sendJson(res, 409, {
          status: 'PAYMENT_NOT_ELIGIBLE',
          error_code: 'PAYMENT_NOT_ELIGIBLE',
          issuer: ISSUER,
          detail: 'Stripe has no Checkout Session for payment_session_id.'
        });
      }
      if (session.status === 'open' && session.url) return send402(res, ctx, { checkout: session });
      if (!isEligible(session)) {
        return sendJson(res, 409, {
          status: 'PAYMENT_NOT_ELIGIBLE',
          error_code: 'PAYMENT_NOT_ELIGIBLE',
          issuer: ISSUER,
          detail: 'payment_session_id is not a paid $497 korsigil-2027-admt Checkout Session.'
        });
      }
      let record = await getReceiptBySession(session.id);
      if (!record) {
        const built = buildReceipt(session);
        record = await getReceipt(built.receipt_id);
        record = record ? await saveReceipt(record) : await saveReceipt(built);
      }
      const apiKey = await provisionStripeApiKey(session.id, 1);
      return sendJson(res, 200, {
        ...attestationBody(record, hasCandidate ? sanitizedResult : null),
        api_key: apiKey,
        credits: 1,
        api_key_header: 'Authorization: Bearer <API_KEY>'
      });
    }

    return send402(res, ctx);
  } catch (err) {
    const code = err.code === 'RECEIPT_STORE_UNAVAILABLE' ? 'RECEIPT_STORE_UNAVAILABLE' : 'CHECKOUT_UNAVAILABLE';
    return sendJson(res, 503, { status: code, error_code: code, issuer: ISSUER });
  }
};
