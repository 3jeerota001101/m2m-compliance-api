const crypto = require('crypto');
const { provisionStripeApiKey, provisionSubscriptionKey, refillSubscriptionCredits } = require('../../lib/payment');
const { buildReceipt, getReceipt, getReceiptBySession, saveReceipt } = require('../../lib/receipts');
const { PLANS, planFromMetadata } = require('../../lib/plans');
const { stripeRequest } = require('../../lib/stripe');

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (typeof req.body === 'string') return resolve(req.body);
    if (Buffer.isBuffer(req.body)) return resolve(req.body.toString('utf8'));
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function verifyStripeSignature(rawBody, header, secret) {
  const parts = String(header || '').split(',').reduce((acc, item) => {
    const [key, value] = item.split('=');
    if (key && value) acc[key.trim()] = value.trim();
    return acc;
  }, {});
  if (!parts.t || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  const actual = Buffer.from(parts.v1, 'hex');
  const wanted = Buffer.from(expected, 'hex');
  return actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted);
}

function isPaidSession(session) {
  return session && session.payment_status === 'paid' && session.currency === 'usd';
}

async function fulfillCheckout(session) {
  const plan = planFromMetadata(session.metadata || {}, session.amount_total);
  if (plan.mode === 'subscription') {
    await provisionSubscriptionKey({
      sessionId: session.id,
      subscriptionId: session.subscription,
      customerId: session.customer,
      plan
    });
    return { provisioned: true, plan: plan.id };
  }
  if (plan.id === 'screen' && session.amount_total === PLANS.screen.amountCents) {
    await provisionStripeApiKey(session.id, 0, { screens: 1, plan: 'screen' });
    return { provisioned: true, plan: 'screen' };
  }
  if (plan.id === 'guard' && session.amount_total === PLANS.guard.amountCents) {
    await provisionStripeApiKey(session.id, 0, { screens: 0, guards: PLANS.guard.guards, plan: 'guard' });
    return { provisioned: true, plan: 'guard' };
  }
  if (session.amount_total !== PLANS.audit.amountCents || session.metadata?.product !== PLANS.audit.product) {
    return { provisioned: false };
  }
  await provisionStripeApiKey(session.id, 1);
  let record = await getReceiptBySession(session.id);
  if (!record) {
    const built = buildReceipt(session);
    record = await getReceipt(built.receipt_id);
    record = record ? await saveReceipt(record) : await saveReceipt(built);
  }
  return { provisioned: true, plan: 'audit', receipt_id: record.receipt_id };
}

async function planFromInvoice(invoice) {
  const subscriptionId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
  if (subscriptionId) {
    const retrieved = await stripeRequest(`/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
    if (retrieved.ok && retrieved.payload) {
      return {
        plan: planFromMetadata(retrieved.payload.metadata || {}, invoice.amount_paid),
        subscriptionId,
        customerId: invoice.customer
      };
    }
  }
  return {
    plan: planFromMetadata(invoice.metadata || {}, invoice.amount_paid),
    subscriptionId,
    customerId: invoice.customer
  };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error_code: 'METHOD_NOT_ALLOWED' });
  const secret = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim().replace(/^['"]|['"]$/g, '');
  if (!secret) return res.status(503).json({ error_code: 'WEBHOOK_UNAVAILABLE' });

  const rawBody = await readRawBody(req);
  if (!verifyStripeSignature(rawBody, req.headers['stripe-signature'], secret)) {
    return res.status(400).json({ error_code: 'WEBHOOK_SIGNATURE_INVALID' });
  }

  let event;
  try { event = JSON.parse(rawBody); } catch (_) {
    return res.status(400).json({ error_code: 'WEBHOOK_PAYLOAD_INVALID' });
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data && event.data.object;
      if (!isPaidSession(session)) return res.status(200).json({ received: true });
      const result = await fulfillCheckout(session);
      return res.status(200).json({ received: true, ...result });
    }

    if (event.type === 'invoice.paid') {
      const invoice = event.data && event.data.object;
      if (!invoice || invoice.status !== 'paid') return res.status(200).json({ received: true });
      const resolved = await planFromInvoice(invoice);
      if (resolved.plan.mode !== 'subscription') return res.status(200).json({ received: true });
      const refill = await refillSubscriptionCredits({
        invoiceId: invoice.id,
        subscriptionId: resolved.subscriptionId,
        customerId: resolved.customerId,
        plan: resolved.plan
      });
      return res.status(200).json({ received: true, refilled: refill.refilled, plan: resolved.plan.id });
    }

    return res.status(200).json({ received: true });
  } catch (_) {
    return res.status(503).json({ error_code: 'RECEIPT_STORE_UNAVAILABLE' });
  }
};

module.exports.config = { api: { bodyParser: false } };
