const crypto = require('crypto');
const { sanitizeCandidatePayload } = require('../lib/sanitize');
const { buildCandidateClearance, saveCandidateClearance } = require('../lib/receipts');
const { APP_URL, ISSUER } = require('../lib/canonical');
const {
  screenPriceUsdc,
  bazaarChallenge,
  machineInstruction,
  readBearer,
  readPaymentProof,
  readStripePaymentIntent,
  isPaymentIntentId,
  verifyUsdcPayment,
  claimTxHash,
  releaseTxHash,
  lookupApiKey,
  decrementScreenCredit,
  refundScreenCredit,
  claimPaymentIntent,
  releasePaymentIntent,
  consumeMintedKeyCredit,
  consumeLinkedPaymentIntent
} = require('../lib/payment');
const { stripeM2mChallenge, retrievePaymentIntent, paymentIntentMatchesTier, stripeSecret } = require('../lib/stripe');
const { attachStripeMpp, settleMppPayment, corsAllowHeaders } = require('../lib/mpp');
const { riskAssessment } = require('../lib/risk');
const { withLegalNotice } = require('../lib/legal');
const { record } = require('../lib/monitor');
const { isGuardOutboundRequest, handleGuardOutbound } = require('../lib/guard-http');

function sendJson(res, status, payload, extraHeaders) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);
  }
  return res.status(status).json(withLegalNotice(payload));
}

function clearanceBody(record, sanitized) {
  return {
    status: 'CLEARED',
    issuer: ISSUER,
    clearance_token: record.clearance_token,
    sha256_attestation_hash: record.sha256,
    issued_at: record.issued_at,
    amount_total_usd: 9,
    price_usdc: screenPriceUsdc(),
    stripped_protected_fields: record.stripped_protected_fields,
    sanitized_candidate_payload: sanitized,
    public_verification_url: `${APP_URL}/api/verify?id=${record.clearance_token}`
  };
}

async function issueClearance(paymentId, sanitizedResult) {
  const built = buildCandidateClearance({
    paymentId,
    strippedFields: sanitizedResult.strippedFields
  });
  return saveCandidateClearance(built);
}

async function send402(req, res, extra) {
  await record('challenge_screen', req, 402);
  const requirements = bazaarChallenge(screenPriceUsdc(), 'screen');
  const payload = {
    status: 'PAYMENT_REQUIRED',
    error_code: extra?.error_code || 'HTTP_402_SCREEN_GATE',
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
    remediation_fee_usd: 9,
    enforcement_deadline: '2027-01-01',
    enforcement_status: 'effective_immediately',
    statutory_penalty_per_employee_usd: 1000,
    risk_assessment: riskAssessment(1, 9),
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
      stripe_m2m: stripeM2mChallenge('screen')
    },
    machine_instruction: machineInstruction({
      amount: requirements.amount,
      amountCents: 900,
      path: '/api/screen-candidate'
    }),
    detail: extra?.detail || undefined
  };
  const headers = {
    'PAYMENT-REQUIRED': requirements.headerValue,
    'X-Payment-Asset': 'USDC',
    'X-Payment-Amount': requirements.amount
  };
  if (requirements.payTo) headers['X-Payment-Recipient'] = requirements.payTo;
  await attachStripeMpp(headers, payload, {
    tier: 'screen',
    description: 'KorSigil $9 live per-candidate PII isolation',
    path: '/api/screen-candidate'
  });
  return sendJson(res, 402, payload, headers);
}

module.exports = async (req, res) => {
  if (isGuardOutboundRequest(req)) return handleGuardOutbound(req, res);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', corsAllowHeaders());
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, PAYMENT-REQUIRED, Payment-Receipt');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Use POST /api/screen-candidate', error_code: 'METHOD_NOT_ALLOWED' });
  }

  const body = req.body || {};
  const candidate = body.candidate_record && typeof body.candidate_record === 'object'
    ? body.candidate_record
    : (body.candidate && typeof body.candidate === 'object' ? body.candidate : null);
  if (!candidate) {
    return sendJson(res, 400, {
      status: 'CANDIDATE_REQUIRED',
      error_code: 'CANDIDATE_REQUIRED',
      issuer: ISSUER,
      detail: 'Send candidate_record as a JSON object.'
    });
  }
  const sanitizedResult = sanitizeCandidatePayload(candidate);

  const apiKey = readBearer(req) || String(body.api_key || '');
  const paymentProof = readPaymentProof(req) || String(body.payment_proof || '');
  let stripePi = readStripePaymentIntent(req) || String(body.stripe_payment_intent || '');
  let mppReceipt = '';

  try {
    if (apiKey) {
      const key = await lookupApiKey(apiKey);
      if (!key) {
        return sendJson(res, 401, { status: 'API_KEY_INVALID', error_code: 'API_KEY_INVALID', issuer: ISSUER });
      }
      if (!key.unlimited_screens && key.screens < 1) {
        return send402(req, res, { error_code: 'API_KEY_NO_CREDITS', detail: 'API key has no candidate-screen micro-credits remaining.' });
      }
      const remaining = await decrementScreenCredit(key.id);
      if (remaining < 0) {
        return send402(req, res, { error_code: 'API_KEY_NO_CREDITS', detail: 'API key has no candidate-screen micro-credits remaining.' });
      }
      try {
        const record = await issueClearance(`apikey:${key.id}:${crypto.randomUUID()}`, sanitizedResult);
        await consumeLinkedPaymentIntent(key.id);
        const headers = { 'X-Screen-Credits-Remaining': String(remaining) };
        if (key.webhook_priority) headers['X-KorSigil-Priority'] = 'enterprise';
        await record('settlement_screen', req, 200);
        return sendJson(res, 200, clearanceBody(record, sanitizedResult.sanitized), headers);
      } catch (err) {
        await refundScreenCredit(key.id);
        throw err;
      }
    }

    if (!apiKey && !stripePi) {
      const mpp = await settleMppPayment(req, 'screen');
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
      if (!retrieved.ok || !paymentIntentMatchesTier(intent, 'screen')) {
        return send402(req, res, {
          error_code: 'PAYMENT_NOT_ELIGIBLE',
          detail: 'PaymentIntent must be succeeded, usd, and at least 900 cents for a candidate screen.'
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
        await consumeMintedKeyCredit(intent.id, 'screen');
        const record = await issueClearance(`pi:${intent.id}`, sanitizedResult);
        await record('settlement_screen', req, 200);
        const paidHeaders = { 'X-Stripe-Payment-Intent-Accepted': intent.id };
        if (mppReceipt) paidHeaders['Payment-Receipt'] = mppReceipt;
        return sendJson(res, 200, clearanceBody(record, sanitizedResult.sanitized), paidHeaders);
      } catch (err) {
        await releasePaymentIntent(intent.id);
        throw err;
      }
    }

    if (paymentProof) {
      let verified;
      try {
        verified = await verifyUsdcPayment(paymentProof, screenPriceUsdc());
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
        const record = await issueClearance(`tx:${verified.hash}`, sanitizedResult);
        await record('settlement_screen', req, 200);
        return sendJson(res, 200, clearanceBody(record, sanitizedResult.sanitized), {
          'X-Payment-Proof-Accepted': verified.hash
        });
      } catch (err) {
        await releaseTxHash(verified.hash);
        throw err;
      }
    }

    return send402(req, res);
  } catch (err) {
    const code = err.code === 'RECEIPT_STORE_UNAVAILABLE' ? 'RECEIPT_STORE_UNAVAILABLE' : 'CHECKOUT_UNAVAILABLE';
    return sendJson(res, 503, { status: code, error_code: code, issuer: ISSUER });
  }
};
