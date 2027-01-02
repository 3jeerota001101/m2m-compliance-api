const crypto = require('crypto');
const { ISSUER } = require('../../lib/canonical');
const {
  resolveTier,
  stripeSecret,
  createAndConfirmPaymentIntent,
  retrievePaymentIntent,
  paymentIntentMatchesTier
} = require('../../lib/stripe');
const {
  isPaymentIntentId,
  provisionStripePaymentIntent,
  readPaymentIntentState,
  lookupApiKey
} = require('../../lib/payment');

function sendJson(res, status, payload) {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.status(status).json(payload);
}

function readId(value, pattern) {
  const text = String(value || '').trim();
  return pattern.test(text) ? text : '';
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error_code: 'METHOD_NOT_ALLOWED', issuer: ISSUER });
  }
  if (!stripeSecret()) {
    return sendJson(res, 503, { status: 'STRIPE_UNAVAILABLE', error_code: 'STRIPE_UNAVAILABLE', issuer: ISSUER });
  }

  const body = req.body || {};
  const tier = resolveTier(body.audit_tier);
  const paymentMethodId = readId(body.payment_method_id, /^pm_[A-Za-z0-9]+$/);
  const customerId = readId(body.customer_id, /^cus_[A-Za-z0-9]+$/);
  const sharedPaymentToken = readId(body.shared_payment_token, /^spt_[A-Za-z0-9]+$/);
  const existingPi = readId(body.payment_intent_id, /^pi_[A-Za-z0-9]+$/);

  if (!paymentMethodId && !sharedPaymentToken && !existingPi) {
    return sendJson(res, 400, {
      status: 'PAYMENT_METHOD_REQUIRED',
      error_code: 'PAYMENT_METHOD_REQUIRED',
      issuer: ISSUER,
      detail: 'Send payment_method_id, shared_payment_token, or a succeeded payment_intent_id.'
    });
  }

  try {
    let intent = null;
    if (existingPi && !paymentMethodId && !sharedPaymentToken) {
      const retrieved = await retrievePaymentIntent(existingPi);
      if (!retrieved.ok || !retrieved.payload || retrieved.payload.error) {
        return sendJson(res, 402, {
          status: 'PAYMENT_INTENT_INVALID',
          error_code: 'PAYMENT_INTENT_INVALID',
          issuer: ISSUER,
          detail: retrieved.payload?.error?.message || 'Stripe has no PaymentIntent for payment_intent_id.'
        });
      }
      intent = retrieved.payload;
    } else {
      const created = await createAndConfirmPaymentIntent({
        tier: tier.id,
        paymentMethodId,
        customerId,
        sharedPaymentToken,
        idempotencyKey: String(req.headers['idempotency-key'] || crypto.randomUUID())
      });
      intent = created.payload;
      if (!created.ok || !intent || intent.error) {
        return sendJson(res, 402, {
          status: 'PAYMENT_FAILED',
          error_code: 'STRIPE_PAYMENT_FAILED',
          issuer: ISSUER,
          payment_intent_id: intent?.payment_intent?.id || intent?.id || null,
          detail: intent?.error?.message || 'Stripe could not confirm the off-session PaymentIntent.'
        });
      }
    }

    if (!isPaymentIntentId(intent.id)) {
      return sendJson(res, 502, { status: 'STRIPE_UNAVAILABLE', error_code: 'STRIPE_UNAVAILABLE', issuer: ISSUER });
    }

    if (intent.status === 'requires_action' || intent.status === 'requires_confirmation') {
      return sendJson(res, 402, {
        status: 'PAYMENT_REQUIRED',
        error_code: 'STRIPE_REQUIRES_ACTION',
        issuer: ISSUER,
        payment_intent_id: intent.id,
        stripe_status: intent.status,
        detail: 'This payment method requires customer authentication. Retry with an off-session payment_method_id or shared_payment_token that can settle without a browser redirect.'
      });
    }

    if (!paymentIntentMatchesTier(intent, tier.id)) {
      return sendJson(res, 402, {
        status: 'PAYMENT_NOT_ELIGIBLE',
        error_code: 'PAYMENT_NOT_ELIGIBLE',
        issuer: ISSUER,
        payment_intent_id: intent.id,
        stripe_status: intent.status,
        detail: `PaymentIntent must be succeeded, usd, and at least ${tier.amountCents} cents for ${tier.id}.`
      });
    }

    const state = await readPaymentIntentState(intent.id);
    if (state === 'consumed') {
      return sendJson(res, 409, {
        status: 'PAYMENT_REPLAY',
        error_code: 'PAYMENT_REPLAY',
        issuer: ISSUER,
        payment_intent_id: intent.id,
        detail: 'This PaymentIntent has already unlocked a paid KorSigil call.'
      });
    }

    const apiKey = await provisionStripePaymentIntent(intent.id, {
      credits: tier.credits,
      screens: tier.screens,
      guards: tier.guards,
      plan: tier.id
    });
    const key = await lookupApiKey(apiKey);
    return sendJson(res, 200, {
      status: 'PAID',
      payment_intent_id: intent.id,
      api_key: apiKey,
      audit_tier: tier.id,
      credits: key ? key.credits : tier.credits,
      micro_credits: key ? key.screens : tier.screens,
      guard_credits: key ? key.guards : tier.guards,
      retry_header: 'X-Stripe-Payment-Intent',
      api_key_header: 'Authorization: Bearer <API_KEY>',
      next: `Retry POST ${tier.path} with header X-Stripe-Payment-Intent: ${intent.id} or Authorization: Bearer ${apiKey}.`
    });
  } catch (err) {
    const code = err.code === 'RECEIPT_STORE_UNAVAILABLE' ? 'RECEIPT_STORE_UNAVAILABLE' : 'STRIPE_UNAVAILABLE';
    return sendJson(res, 503, { status: code, error_code: code, issuer: ISSUER });
  }
};
