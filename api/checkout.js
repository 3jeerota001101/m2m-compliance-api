const crypto = require('crypto');
const { APP_URL, ISSUER } = require('../lib/canonical');
const { resolvePlan, planPriceId } = require('../lib/plans');
const { stripeSecret, stripeRequest } = require('../lib/stripe');
const { provisionSubscriptionKey, provisionStripeApiKey, lookupApiKey } = require('../lib/payment');
const { planFromMetadata } = require('../lib/plans');
const { determineJurisdiction } = require('../lib/jurisdictions');

function sendJson(res, status, payload) {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.status(status).json(payload);
}

async function createCheckout(plan, ctx) {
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
    if (plan.interval) params.append('line_items[0][price_data][recurring][interval]', plan.interval);
  }
  params.append('metadata[plan]', plan.id);
  params.append('metadata[product]', plan.product);
  params.append('metadata[company]', ctx.company);
  params.append('metadata[state]', ctx.state);
  params.append('metadata[ats]', ctx.ats);
  params.append('metadata[headcount]', String(ctx.headcount));
  params.append('metadata[credits]', String(plan.audits));
  params.append('metadata[screens]', String(plan.screens));
  params.append('metadata[guards]', String(plan.guards || 0));
  if (plan.mode === 'subscription') {
    params.append('subscription_data[metadata][plan]', plan.id);
    params.append('subscription_data[metadata][product]', plan.product);
  }
  return stripeRequest('/v1/checkout/sessions', {
    method: 'POST',
    body: params.toString(),
    idempotencyKey: crypto.randomUUID()
  });
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error_code: 'METHOD_NOT_ALLOWED', issuer: ISSUER });
  }
  if (!stripeSecret()) {
    return sendJson(res, 503, { status: 'STRIPE_UNAVAILABLE', error_code: 'STRIPE_UNAVAILABLE', issuer: ISSUER });
  }

  const body = req.body || {};
  try {
    if (body.payment_session_id) {
      const retrieved = await stripeRequest(`/v1/checkout/sessions/${encodeURIComponent(body.payment_session_id)}`);
      const session = retrieved.payload;
      if (!retrieved.ok || !session || session.error) {
        return sendJson(res, 409, { status: 'PAYMENT_NOT_ELIGIBLE', error_code: 'PAYMENT_NOT_ELIGIBLE', issuer: ISSUER });
      }
      if (session.status === 'open' && session.url) {
        return sendJson(res, 402, {
          status: 'PAYMENT_REQUIRED',
          checkout_url: session.url,
          payment_session_id: session.id,
          issuer: ISSUER
        });
      }
      if (session.payment_status !== 'paid') {
        return sendJson(res, 409, { status: 'PAYMENT_NOT_ELIGIBLE', error_code: 'PAYMENT_NOT_ELIGIBLE', issuer: ISSUER });
      }
      const plan = planFromMetadata(session.metadata || {}, session.amount_total);
      let apiKey;
      if (plan.mode === 'subscription') {
        apiKey = await provisionSubscriptionKey({
          sessionId: session.id,
          subscriptionId: session.subscription,
          customerId: session.customer,
          plan
        });
      } else {
        apiKey = await provisionStripeApiKey(session.id, plan.audits, { screens: plan.screens, guards: plan.guards, plan: plan.id });
      }
      const key = await lookupApiKey(apiKey);
      return sendJson(res, 200, {
        status: plan.mode === 'subscription' ? 'SUBSCRIPTION_ACTIVE' : 'PAID',
        issuer: ISSUER,
        plan: plan.id,
        api_key: apiKey,
        credits: plan.unlimitedAudits ? 'unlimited' : (key ? key.credits : plan.audits),
        screen_credits: plan.unlimitedScreens ? 'unlimited' : (key ? key.screens : plan.screens),
        guard_credits: plan.unlimitedGuards ? 'unlimited' : (key ? key.guards : plan.guards),
        api_key_header: 'Authorization: Bearer <API_KEY>'
      });
    }

    const plan = resolvePlan(body.plan);
    const ctx = {
      company: String(body.company || 'Enterprise Organization').slice(0, 500),
      state: determineJurisdiction(
        body.state == null || String(body.state).trim() === ''
          ? { ...body, state: 'CA' }
          : body
      ).code,
      ats: String(body.ats || 'Greenhouse').slice(0, 100),
      headcount: Math.max(1, Math.floor(Number(body.headcount) || 150))
    };
    const created = await createCheckout(plan, ctx);
    if (!created.ok || !created.payload?.url) {
      return sendJson(res, 503, { status: 'CHECKOUT_UNAVAILABLE', error_code: 'CHECKOUT_UNAVAILABLE', issuer: ISSUER });
    }
    return sendJson(res, 200, {
      status: 'CHECKOUT_CREATED',
      issuer: ISSUER,
      plan: plan.id,
      amount_usd: plan.amountUsd,
      checkout_url: created.payload.url,
      payment_session_id: created.payload.id
    });
  } catch (_) {
    return sendJson(res, 503, { status: 'CHECKOUT_UNAVAILABLE', error_code: 'CHECKOUT_UNAVAILABLE', issuer: ISSUER });
  }
};
