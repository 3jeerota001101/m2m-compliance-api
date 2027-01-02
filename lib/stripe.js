const { APP_URL } = require('./canonical');

const STRIPE_HOST = ['api', 'stripe', 'com'].join('.');
const SPT_VERSION = '2026-09-30.preview';

const TIERS = {
  audit: {
    id: 'audit',
    product: 'korsigil-2027-admt',
    amountCents: 4900,
    amountUsd: 49,
    credits: 1,
    screens: 0,
    guards: 0,
    path: '/api/audit'
  },
  screen: {
    id: 'screen',
    product: 'korsigil-screen-candidate',
    amountCents: 900,
    amountUsd: 9,
    credits: 0,
    screens: 1,
    guards: 0,
    path: '/api/screen-candidate'
  },
  guard: {
    id: 'guard',
    product: 'korsigil-guard-pack',
    amountCents: 900,
    amountUsd: 9,
    credits: 0,
    screens: 0,
    guards: 25,
    path: '/api/guard-outbound'
  },
  guard_call: {
    id: 'guard_call',
    product: 'korsigil-guard-call',
    amountCents: 100,
    amountUsd: 1,
    credits: 0,
    screens: 0,
    guards: 1,
    path: '/api/guard-outbound'
  }
};

function stripeSecret() {
  return String(process.env.STRIPE_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
}

function resolveTier(value) {
  const raw = String(value || 'audit').trim().toLowerCase();
  if (raw === 'screen' || raw === 'screen-candidate' || raw === 'screen_candidate' || raw === '9') {
    return TIERS.screen;
  }
  if (raw === 'guard' || raw === 'guard-pack' || raw === 'guard_pack') {
    return TIERS.guard;
  }
  if (raw === 'guard_call' || raw === 'guard-call' || raw === 'guard-outbound' || raw === 'guard_outbound' || raw === '1') {
    return TIERS.guard_call;
  }
  return TIERS.audit;
}

function stripeM2mChallenge(tier) {
  const product = resolveTier(tier);
  return {
    endpoint: `POST ${APP_URL}/api/pay/stripe-intent`,
    amount_cents: product.amountCents,
    currency: 'usd',
    audit_tier: product.id,
    retry_header: 'X-Stripe-Payment-Intent',
    instructions: `Send { payment_method_id } or { shared_payment_token } to POST /api/pay/stripe-intent to confirm off-session payment immediately, then retry POST ${product.path} with header X-Stripe-Payment-Intent: <pi_id>.`
  };
}

async function stripeRequest(path, { method = 'GET', body, idempotencyKey, version } = {}) {
  const secret = stripeSecret();
  if (!secret) return { ok: false, status: 0, payload: null };
  const headers = { Authorization: `Bearer ${secret}` };
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (version) headers['Stripe-Version'] = version;
  const res = await fetch(`https://${STRIPE_HOST}${path}`, { method, headers, body });
  let payload = null;
  try {
    payload = await res.json();
  } catch (_) {
    payload = null;
  }
  return { ok: res.ok, status: res.status, payload };
}

async function retrievePaymentIntent(piId) {
  return stripeRequest(`/v1/payment_intents/${encodeURIComponent(piId)}`);
}

let cachedProfileId = '';
let cachedProfileAt = 0;

function profileIdFrom(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const candidates = [payload.id, payload.network_id, payload.networkId, payload.profile, payload.profile_id];
  for (const value of candidates) {
    const id = String(value || '').trim();
    if (/^profile_[A-Za-z0-9_]+$/.test(id)) return id;
  }
  return '';
}

async function retrieveBusinessProfileId() {
  if (cachedProfileId && Date.now() - cachedProfileAt < 10 * 60 * 1000) return cachedProfileId;
  const versions = [
    '2026-12-16.preview',
    '2026-10-28.preview',
    '2026-09-30.preview',
    '2026-07-29.preview',
    '2026-06-24.preview',
    '2026-04-22.preview',
    ''
  ];
  for (const version of versions) {
    const result = await stripeRequest('/v2/network/business_profiles/me', version ? { version } : {});
    const id = profileIdFrom(result && result.payload);
    if (result.ok && id) {
      cachedProfileId = id;
      cachedProfileAt = Date.now();
      return cachedProfileId;
    }
  }
  const account = await stripeRequest('/v1/account');
  const accountId = profileIdFrom(account && account.payload);
  if (account.ok && accountId) {
    cachedProfileId = accountId;
    cachedProfileAt = Date.now();
    return cachedProfileId;
  }
  return '';
}

async function createAndConfirmPaymentIntent({
  tier,
  paymentMethodId,
  customerId,
  sharedPaymentToken,
  idempotencyKey
}) {
  const product = resolveTier(tier);
  const params = new URLSearchParams();
  params.append('amount', String(product.amountCents));
  params.append('currency', 'usd');
  params.append('confirm', 'true');
  params.append('off_session', 'true');
  params.append('automatic_payment_methods[enabled]', 'true');
  params.append('automatic_payment_methods[allow_redirects]', 'never');
  params.append('metadata[product]', product.product);
  params.append('metadata[audit_tier]', product.id);
  if (customerId) params.append('customer', customerId);

  let version;
  if (sharedPaymentToken) {
    params.append('payment_method_data[shared_payment_granted_token]', sharedPaymentToken);
    version = SPT_VERSION;
  } else if (paymentMethodId) {
    params.append('payment_method', paymentMethodId);
  }

  return stripeRequest('/v1/payment_intents', {
    method: 'POST',
    body: params.toString(),
    idempotencyKey,
    version
  });
}

function paymentIntentMatchesTier(intent, tier) {
  const product = resolveTier(tier);
  if (!intent || intent.status !== 'succeeded') return false;
  if (String(intent.currency || '').toLowerCase() !== 'usd') return false;
  const amount = Number(intent.amount_received || intent.amount || 0);
  const metaTier = String(intent.metadata?.audit_tier || '').toLowerCase();
  const metaProduct = String(intent.metadata?.product || '');
  if (metaTier && metaTier !== product.id) return false;
  if (metaProduct && metaProduct !== product.product) return false;
  if (product.id === 'audit') return amount >= TIERS.audit.amountCents;
  if (product.id === 'guard') {
    if (!metaTier && !metaProduct) return false;
    return amount >= TIERS.guard.amountCents;
  }
  if (product.id === 'guard_call') {
    return amount >= TIERS.guard_call.amountCents && amount < TIERS.screen.amountCents;
  }
  if (metaTier === 'guard' || metaProduct === TIERS.guard.product) return false;
  return amount >= TIERS.screen.amountCents && amount < TIERS.audit.amountCents;
}

module.exports = {
  TIERS,
  stripeSecret,
  resolveTier,
  stripeM2mChallenge,
  stripeRequest,
  retrievePaymentIntent,
  retrieveBusinessProfileId,
  createAndConfirmPaymentIntent,
  paymentIntentMatchesTier
};
