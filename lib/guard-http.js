const crypto = require('crypto');
const { APP_URL, ISSUER } = require('./canonical');
const { redis } = require('./kv');
const { withLegalNotice } = require('./legal');
const { guardPayload } = require('./guard');
const { buildGuardReceipt, saveGuardReceipt } = require('./receipts');
const {
  guardPriceUsdc,
  bazaarChallenge,
  bazaarDiscovery,
  paymentRequirements,
  machineInstruction,
  readBearer,
  readPaymentProof,
  readStripePaymentIntent,
  isPaymentIntentId,
  verifyUsdcPayment,
  claimTxHash,
  releaseTxHash,
  lookupApiKey,
  decrementGuardCredit,
  refundGuardCredit,
  claimPaymentIntent,
  releasePaymentIntent,
  consumeMintedKeyCredit,
  consumeLinkedPaymentIntent,
  provisionStripeApiKey
} = require('./payment');
const { stripeM2mChallenge, retrievePaymentIntent, paymentIntentMatchesTier, stripeSecret, stripeRequest } = require('./stripe');
const { attachStripeMpp, settleMppPayment, corsAllowHeaders } = require('./mpp');
const { PLANS, planPriceId } = require('./plans');
const { record } = require('./monitor');

const DAILY_LIMIT = 5;

function requestPath(req) {
  return String(req.url || req.path || '');
}

function isPreviewGuardRequest(req) {
  const query = req.query || {};
  if (String(query.guard || '') === 'preview') return true;
  return /(?:^|\/)preview-guard(?:\?|$)/.test(requestPath(req));
}

function isGuardOutboundRequest(req) {
  const query = req.query || {};
  if (String(query.guard || '') === 'outbound') return true;
  return /(?:^|\/)guard-outbound(?:\?|$)/.test(requestPath(req));
}

function sendJson(res, status, payload, extraHeaders) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  }
  return res.status(status).json(withLegalNotice(payload));
}

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const realIp = String(req.headers['x-real-ip'] || '').trim();
  return forwarded || realIp || 'unknown';
}

async function enforceRateLimit(ip) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `preview_guard:${ip}:${day}`;
  const incr = await redis(['INCR', key]);
  const count = Number(incr.result) || 0;
  if (count === 1) await redis(['EXPIRE', key, 90000]);
  return { allowed: count <= DAILY_LIMIT, count, remaining: Math.max(DAILY_LIMIT - count, 0) };
}

function readGuardInput(body) {
  const payload = Object.prototype.hasOwnProperty.call(body, 'payload') ? body.payload : body.text;
  const context = body.context && typeof body.context === 'object' ? body.context : {};
  return { payload, context };
}

function payloadMissing(payload) {
  return payload === undefined || payload === null || payload === '';
}

async function createGuardCheckout() {
  if (!stripeSecret()) return null;
  const plan = PLANS.guard;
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
    params.append('line_items[0][price_data][product_data][name]', `KorSigil ${plan.name}`);
    params.append('line_items[0][price_data][unit_amount]', String(plan.amountCents));
    params.append('line_items[0][quantity]', '1');
  }
  params.append('metadata[plan]', plan.id);
  params.append('metadata[product]', plan.product);
  params.append('metadata[credits]', '0');
  params.append('metadata[screens]', '0');
  params.append('metadata[guards]', String(plan.guards));
  const { ok, payload } = await stripeRequest('/v1/checkout/sessions', {
    method: 'POST',
    body: params.toString(),
    idempotencyKey: crypto.randomUUID()
  });
  if (!ok || !payload || !payload.url) return null;
  return payload;
}

function nextStep(checkout) {
  const amount = guardPriceUsdc();
  const requirements = paymentRequirements(amount, bazaarDiscovery('guard'));
  return {
    message: 'This free preview returns redaction counts only. Settle POST /api/guard-outbound to receive the sanitized payload and a KS-GUARD receipt.',
    endpoint: `POST ${APP_URL}/api/guard-outbound`,
    price_usd: 1,
    price_usdc: amount,
    pack: {
      plan: 'guard',
      price_usd: 9,
      calls: 25,
      checkout: `POST ${APP_URL}/api/checkout`,
      stripe_intent: `POST ${APP_URL}/api/pay/stripe-intent`,
      audit_tier: 'guard'
    },
    checkout_url: checkout ? checkout.url : null,
    payment_session_id: checkout ? checkout.id : null,
    x402: {
      accepts: requirements.accepts,
      recipient: requirements.payTo || null,
      retry_header: 'X-Payment-Proof'
    },
    stripe_m2m: stripeM2mChallenge('guard_call'),
    machine_instruction: machineInstruction({
      amount,
      amountCents: 100,
      path: '/api/guard-outbound'
    })
  };
}

async function send402(req, res, extra) {
  await record('challenge_guard', req, 402);
  const requirements = bazaarChallenge(guardPriceUsdc(), 'guard');
  let checkout = extra?.checkout || null;
  if (!checkout) {
    try { checkout = await createGuardCheckout(); } catch (_) { checkout = null; }
  }
  const payload = {
    status: 'PAYMENT_REQUIRED',
    error_code: extra?.error_code || 'HTTP_402_GUARD_GATE',
    issuer: ISSUER,
    resource: requirements.discovery.resource,
    description: requirements.discovery.description,
    mimeType: requirements.discovery.mimeType,
    outputSchema: requirements.discovery.outputSchema,
    payTo: requirements.payTo || null,
    maxAmountRequired: requirements.units,
    network: 'base',
    extensions: {
      bazaar: requirements.discovery.bazaar
    },
    remediation_fee_usd: 1,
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
      api_key_header: 'Authorization: Bearer <API_KEY>',
      stripe_m2m: stripeM2mChallenge('guard_call')
    },
    checkout_url: checkout ? checkout.url : null,
    payment_session_id: checkout ? checkout.id : null,
    pack: {
      plan: 'guard',
      amount_usd: 9,
      calls: 25,
      checkout: `POST ${APP_URL}/api/checkout`,
      stripe_m2m: stripeM2mChallenge('guard')
    },
    machine_instruction: machineInstruction({
      amount: requirements.amount,
      amountCents: 100,
      path: '/api/guard-outbound'
    }),
    detail: extra?.detail || undefined
  };
  const headers = {
    'PAYMENT-REQUIRED': requirements.headerValue,
    'X-Payment-Asset': 'USDC',
    'X-Payment-Amount': requirements.amount
  };
  if (requirements.payTo) headers['X-Payment-Recipient'] = requirements.payTo;
  if (checkout) headers.Link = `<${checkout.url}>; rel="payment"`;
  await attachStripeMpp(headers, payload, {
    tier: 'guard_call',
    description: 'KorSigil $1 outbound PII and prompt redaction firewall',
    path: '/api/guard-outbound'
  });
  return sendJson(res, 402, payload, headers);
}

function paidBody(receipt, guarded) {
  return {
    status: 'GUARDED',
    issuer: ISSUER,
    sanitized_payload: guarded.sanitized_payload,
    redactions_summary: guarded.redactions_summary,
    commitment_flags: guarded.commitment_flags,
    guard_receipt_id: receipt.guard_receipt_id,
    sha256_attestation_hash: receipt.sha256,
    public_verification_url: `${APP_URL}/api/verify?id=${receipt.guard_receipt_id}`,
    issued_at: receipt.issued_at,
    amount_total_usd: 1,
    price_usdc: guardPriceUsdc()
  };
}

async function issueGuardReceipt(paymentId, guarded) {
  const built = buildGuardReceipt({
    paymentId,
    redactionsSummary: guarded.redactions_summary,
    commitmentFlagCount: (guarded.commitment_flags || []).length
  });
  return saveGuardReceipt(built);
}

async function handlePreviewGuard(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error_code: 'METHOD_NOT_ALLOWED', detail: 'Use POST /api/preview-guard', issuer: ISSUER });
  }

  const body = req.body || {};
  const { payload, context } = readGuardInput(body);
  if (payloadMissing(payload)) {
    return sendJson(res, 400, {
      status: 'PAYLOAD_REQUIRED',
      error_code: 'PAYLOAD_REQUIRED',
      issuer: ISSUER,
      detail: 'Send payload and optional context. Raw input is processed in memory and is not stored.'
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
        detail: 'Free guard preview is limited to 5 calls per day per IP.',
        retry_after_utc_day: true
      });
    }
  } catch (_) {
    return sendJson(res, 503, { status: 'RECEIPT_STORE_UNAVAILABLE', error_code: 'RECEIPT_STORE_UNAVAILABLE', issuer: ISSUER });
  }

  const guarded = guardPayload(payload, context);
  let checkout = null;
  try { checkout = await createGuardCheckout(); } catch (_) { checkout = null; }
  await record('preview_guard', req, 200);
  return sendJson(res, 200, {
    status: 'PREVIEW_GUARD',
    issuer: ISSUER,
    free: true,
    redactions_summary: guarded.redactions_summary,
    next_step: nextStep(checkout)
  });
}

async function handleGuardOutbound(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', corsAllowHeaders(['X-Payment-Session']));
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, PAYMENT-REQUIRED, Payment-Receipt, Link');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Use POST /api/guard-outbound', error_code: 'METHOD_NOT_ALLOWED' });
  }

  const body = req.body || {};
  const { payload, context } = readGuardInput(body);
  if (payloadMissing(payload)) {
    return sendJson(res, 400, {
      status: 'PAYLOAD_REQUIRED',
      error_code: 'PAYLOAD_REQUIRED',
      issuer: ISSUER,
      detail: 'Send payload and optional context. Raw input is processed in memory and is not stored.'
    });
  }

  const apiKey = readBearer(req) || String(body.api_key || '');
  const paymentProof = readPaymentProof(req) || String(body.payment_proof || '');
  let stripePi = readStripePaymentIntent(req) || String(body.stripe_payment_intent || '');
  const paymentSessionId = body.payment_session_id || req.headers['x-payment-session'] || '';
  let mppReceipt = '';

  try {
    if (apiKey) {
      const key = await lookupApiKey(apiKey);
      if (!key) {
        return sendJson(res, 401, { status: 'API_KEY_INVALID', error_code: 'API_KEY_INVALID', issuer: ISSUER });
      }
      if (!key.unlimited_guards && key.guards < 1) {
        return send402(req, res, { error_code: 'API_KEY_NO_CREDITS', detail: 'API key has no guard micro-credits remaining.' });
      }
      const remaining = await decrementGuardCredit(key.id);
      if (remaining < 0) {
        return send402(req, res, { error_code: 'API_KEY_NO_CREDITS', detail: 'API key has no guard micro-credits remaining.' });
      }
      try {
        const guarded = guardPayload(payload, context);
        const receipt = await issueGuardReceipt(`apikey:${key.id}:${crypto.randomUUID()}`, guarded);
        await consumeLinkedPaymentIntent(key.id);
        const headers = { 'X-Guard-Credits-Remaining': String(remaining) };
        if (key.webhook_priority) headers['X-KorSigil-Priority'] = 'enterprise';
        await record('settlement_guard', req, 200);
        return sendJson(res, 200, paidBody(receipt, guarded), headers);
      } catch (err) {
        await refundGuardCredit(key.id);
        throw err;
      }
    }

    if (!apiKey && !stripePi) {
      const mpp = await settleMppPayment(req, 'guard_call');
      if (mpp && mpp.error_code) {
        return send402(req, res, { error_code: mpp.error_code, detail: mpp.detail });
      }
      if (mpp && mpp.intent) {
        stripePi = mpp.intent.id;
        mppReceipt = mpp.receipt;
      }
    }

    if (stripePi) {
      if (!isPaymentIntentId(stripePi) || !stripeSecret()) {
        return send402(req, res, { error_code: 'PAYMENT_INTENT_INVALID', detail: 'X-Stripe-Payment-Intent must be a succeeded Stripe PaymentIntent id.' });
      }
      const retrieved = await retrievePaymentIntent(stripePi);
      const intent = retrieved.payload;
      const callOk = retrieved.ok && paymentIntentMatchesTier(intent, 'guard_call');
      const packOk = retrieved.ok && paymentIntentMatchesTier(intent, 'guard');
      if (!callOk && !packOk) {
        return send402(req, res, {
          error_code: 'PAYMENT_NOT_ELIGIBLE',
          detail: 'PaymentIntent must be succeeded, usd, and at least 100 cents for one guard call or 900 cents for a 25-call guard pack.'
        });
      }
      const claimed = await claimPaymentIntent(intent.id);
      if (!claimed) {
        return sendJson(res, 409, {
          status: 'PAYMENT_REPLAY',
          error_code: 'PAYMENT_REPLAY',
          issuer: ISSUER,
          detail: 'This PaymentIntent has already been used.'
        });
      }
      try {
        await consumeMintedKeyCredit(intent.id, 'guard');
        const guarded = guardPayload(payload, context);
        const receipt = await issueGuardReceipt(`pi:${intent.id}`, guarded);
        await record('settlement_guard', req, 200);
        const paidHeaders = { 'X-Stripe-Payment-Intent-Accepted': intent.id };
        if (mppReceipt) paidHeaders['Payment-Receipt'] = mppReceipt;
        return sendJson(res, 200, paidBody(receipt, guarded), paidHeaders);
      } catch (err) {
        await releasePaymentIntent(intent.id);
        throw err;
      }
    }

    if (paymentProof) {
      let verified;
      try {
        verified = await verifyUsdcPayment(paymentProof, guardPriceUsdc());
      } catch (err) {
        if (err.code === 'CRYPTO_RAIL_UNAVAILABLE' || err.code === 'RPC_UNAVAILABLE') {
          return sendJson(res, 503, { status: err.code, error_code: err.code, issuer: ISSUER });
        }
        return send402(req, res, { error_code: err.code || 'PAYMENT_PROOF_INVALID', detail: err.message });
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
        const guarded = guardPayload(payload, context);
        const receipt = await issueGuardReceipt(`tx:${verified.hash}`, guarded);
        await record('settlement_guard', req, 200);
        return sendJson(res, 200, paidBody(receipt, guarded), {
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
      if (session.status === 'open' && session.url) return send402(req, res, { checkout: session });
      if (session.payment_status !== 'paid' || session.amount_total !== PLANS.guard.amountCents) {
        return sendJson(res, 409, {
          status: 'PAYMENT_NOT_ELIGIBLE',
          error_code: 'PAYMENT_NOT_ELIGIBLE',
          issuer: ISSUER,
          detail: 'payment_session_id is not a paid $9 guard pack Checkout Session.'
        });
      }
      const minted = await provisionStripeApiKey(session.id, 0, { screens: 0, guards: PLANS.guard.guards, plan: 'guard' });
      const key = await lookupApiKey(minted);
      if (!key) {
        return sendJson(res, 503, { status: 'RECEIPT_STORE_UNAVAILABLE', error_code: 'RECEIPT_STORE_UNAVAILABLE', issuer: ISSUER });
      }
      const remaining = await decrementGuardCredit(key.id);
      if (remaining < 0) {
        return send402(req, res, { error_code: 'API_KEY_NO_CREDITS', detail: 'Guard pack has no remaining calls.' });
      }
      try {
        const guarded = guardPayload(payload, context);
        const receipt = await issueGuardReceipt(`session:${session.id}:${crypto.randomUUID()}`, guarded);
        await record('settlement_guard', req, 200);
        return sendJson(res, 200, {
          ...paidBody(receipt, guarded),
          api_key: minted,
          guard_credits: remaining,
          api_key_header: 'Authorization: Bearer <API_KEY>'
        }, { 'X-Guard-Credits-Remaining': String(remaining) });
      } catch (err) {
        await refundGuardCredit(key.id);
        throw err;
      }
    }

    return send402(req, res);
  } catch (err) {
    const code = err.code === 'RECEIPT_STORE_UNAVAILABLE' ? 'RECEIPT_STORE_UNAVAILABLE' : 'CHECKOUT_UNAVAILABLE';
    return sendJson(res, 503, { status: code, error_code: code, issuer: ISSUER });
  }
}

module.exports = {
  isPreviewGuardRequest,
  isGuardOutboundRequest,
  handlePreviewGuard,
  handleGuardOutbound
};
