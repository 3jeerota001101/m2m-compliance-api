const crypto = require('crypto');
const { APP_URL } = require('./canonical');
const {
  stripeSecret,
  resolveTier,
  retrieveBusinessProfileId,
  createAndConfirmPaymentIntent,
  paymentIntentMatchesTier
} = require('./stripe');

const REALM = 'korsigil.com';
const METHOD = 'stripe';
const INTENT = 'charge';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SPT_RE = /^spt_[A-Za-z0-9]+$/;

function mppSecretKey() {
  const secret = stripeSecret();
  if (!secret) return '';
  return crypto.createHmac('sha256', secret).update('mpp-challenge-signing').digest('base64');
}

function livemode() {
  const secret = stripeSecret();
  if (!secret) return true;
  return !secret.includes('_test_');
}

function jcs(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(jcs).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${jcs(value[key])}`).join(',')}}`;
}

function b64url(value) {
  return Buffer.from(typeof value === 'string' ? value : jcs(value)).toString('base64url');
}

function fromB64url(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    return Buffer.from(raw, 'base64url').toString('utf8');
  } catch (_) {
    return '';
  }
}

function quoteParam(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function bindId({ realm, method, intent, request, expires, digest, opaque }) {
  const secret = mppSecretKey();
  if (!secret) return '';
  const payload = [realm, method, intent, request, expires || '', digest || '', opaque || ''].join('|');
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

function parseAuthParams(header) {
  const text = String(header || '');
  const challenges = [];
  const parts = text.split(/,(?=\s*Payment\s)/i);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!/^Payment\b/i.test(trimmed)) continue;
    const params = {};
    const re = /([a-z0-9_-]+)=("(?:\\.|[^"\\])*"|[^\s,]+)/gi;
    let match;
    while ((match = re.exec(trimmed))) {
      let value = match[2];
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
      params[match[1].toLowerCase()] = value;
    }
    if (params.method) challenges.push(params);
  }
  return challenges;
}

function decodeJsonParam(value) {
  const decoded = fromB64url(value);
  if (!decoded) return null;
  try {
    return JSON.parse(decoded);
  } catch (_) {
    return null;
  }
}

function normalizeProfileId(value) {
  const id = String(value || '').trim().replace(/^['"]|['"]$/g, '').trim();
  return /^profile_[A-Za-z0-9_]+$/.test(id) ? id : '';
}

async function resolveNetworkId() {
  const fromEnv = normalizeProfileId(process.env.STRIPE_PROFILE_ID || process.env.STRIPE_NETWORK_ID || '');
  if (fromEnv) return fromEnv;
  return retrieveBusinessProfileId();
}

function requestObject(tier, networkId, description) {
  const product = resolveTier(tier);
  return {
    amount: String(product.amountCents),
    currency: 'usd',
    decimals: 2,
    description: description || `KorSigil ${product.id}`,
    methodDetails: {
      livemode: livemode(),
      networkId,
      paymentMethodTypes: ['card', 'link']
    }
  };
}

async function buildStripeChallenge({ tier, description, path } = {}) {
  const product = resolveTier(tier);
  const networkId = await resolveNetworkId();
  if (!networkId) return null;
  const request = b64url(requestObject(product.id, networkId, description));
  const expires = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
  const opaque = b64url({ route: path || product.path });
  const id = bindId({
    realm: REALM,
    method: METHOD,
    intent: INTENT,
    request,
    expires,
    digest: '',
    opaque
  });
  if (!id) return null;
  const params = {
    id,
    realm: REALM,
    method: METHOD,
    intent: INTENT,
    request,
    description: description || `KorSigil ${product.id}`,
    expires,
    opaque
  };
  const wwwAuthenticate = [
    'Payment',
    `id=${quoteParam(params.id)}`,
    `realm=${quoteParam(params.realm)}`,
    `method=${quoteParam(params.method)}`,
    `intent=${quoteParam(params.intent)}`,
    `request=${quoteParam(params.request)}`,
    `description=${quoteParam(params.description)}`,
    `expires=${quoteParam(params.expires)}`,
    `opaque=${quoteParam(params.opaque)}`
  ].join(', ').replace('Payment, ', 'Payment ');
  return {
    wwwAuthenticate,
    body: {
      protocol: 'mpp',
      scheme: 'Payment',
      method: METHOD,
      intent: INTENT,
      realm: REALM,
      id,
      amount: String(product.amountCents),
      currency: 'usd',
      decimals: 2,
      network_id: networkId,
      networkId,
      payment_method_types: ['card', 'link'],
      expires,
      retry_header: 'Authorization: Payment <credential>',
      credential_payload: { spt: 'spt_...' },
      receipt_header: 'Payment-Receipt',
      request: requestObject(product.id, networkId, description)
    }
  };
}

async function attachStripeMpp(headers, payload, options) {
  try {
    const challenge = await buildStripeChallenge(options);
    if (!challenge) {
      if (payload && payload.payment && typeof payload.payment === 'object') {
        payload.payment.mpp = {
          protocol: 'mpp',
          scheme: 'Payment',
          method: METHOD,
          intent: INTENT,
          realm: REALM,
          retry_header: 'Authorization: Payment <credential>',
          status: stripeSecret() ? 'STRIPE_PROFILE_ID_UNAVAILABLE' : 'STRIPE_UNAVAILABLE'
        };
      }
      return null;
    }
    headers['WWW-Authenticate'] = challenge.wwwAuthenticate;
    if (payload && payload.payment && typeof payload.payment === 'object') {
      payload.payment.mpp = challenge.body;
    }
    return challenge;
  } catch (_) {
    return null;
  }
}

function readMppCredential(req) {
  const headers = req && req.headers ? req.headers : {};
  const candidates = [
    headers.authorization,
    headers['payment-authorization'],
    headers['Payment-Authorization']
  ];
  for (const header of candidates) {
    const match = String(header || '').match(/^Payment\s+(\S+)$/i);
    if (match) return match[1];
  }
  return '';
}

function parseCredential(token) {
  const decoded = fromB64url(token);
  if (!decoded) return null;
  try {
    const value = JSON.parse(decoded);
    if (!value || typeof value !== 'object') return null;
    return value;
  } catch (_) {
    return null;
  }
}

function challengeFromCredential(credential) {
  const challenge = credential && credential.challenge;
  if (!challenge || typeof challenge !== 'object') return null;
  return {
    id: String(challenge.id || ''),
    realm: String(challenge.realm || ''),
    method: String(challenge.method || ''),
    intent: String(challenge.intent || ''),
    request: String(challenge.request || ''),
    expires: String(challenge.expires || ''),
    digest: String(challenge.digest || ''),
    opaque: String(challenge.opaque || ''),
    header: String(challenge.header || '')
  };
}

function verifyBoundChallenge(challenge, tier) {
  if (!challenge || challenge.method !== METHOD || challenge.intent !== INTENT) {
    return { ok: false, error_code: 'method-unsupported', detail: 'MPP Credential must answer a stripe charge Challenge.' };
  }
  if (challenge.realm !== REALM) {
    return { ok: false, error_code: 'invalid-challenge', detail: 'MPP Challenge realm does not match this seller.' };
  }
  const expectedId = bindId(challenge);
  if (!expectedId || expectedId !== challenge.id) {
    return { ok: false, error_code: 'invalid-challenge', detail: 'MPP Challenge id is missing, expired, or not bound to these payment terms.' };
  }
  if (challenge.expires) {
    const expiresAt = Date.parse(challenge.expires);
    if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) {
      return { ok: false, error_code: 'payment-expired', detail: 'MPP Challenge has expired. Request a fresh HTTP 402 Challenge.' };
    }
  }
  const request = decodeJsonParam(challenge.request);
  const product = resolveTier(tier);
  if (!request || String(request.amount) !== String(product.amountCents) || String(request.currency || '').toLowerCase() !== 'usd') {
    return { ok: false, error_code: 'payment-insufficient', detail: `MPP Challenge amount must be ${product.amountCents} usd cents.` };
  }
  return { ok: true, request };
}

function receiptHeader(intentId, externalId) {
  const receipt = {
    method: METHOD,
    reference: intentId,
    status: 'success',
    timestamp: new Date().toISOString()
  };
  if (externalId) receipt.externalId = String(externalId);
  return b64url(receipt);
}

async function settleMppPayment(req, tier) {
  const token = readMppCredential(req);
  if (!token) return null;
  if (!stripeSecret()) {
    return { error_code: 'STRIPE_UNAVAILABLE', detail: 'Stripe is not configured for MPP settlement.' };
  }
  const credential = parseCredential(token);
  if (!credential) {
    return { error_code: 'malformed-credential', detail: 'Authorization Payment Credential must be base64url JSON.' };
  }
  const challenge = challengeFromCredential(credential);
  const verified = verifyBoundChallenge(challenge, tier);
  if (!verified.ok) return verified;
  const spt = String(credential.payload && credential.payload.spt || '').trim();
  if (!SPT_RE.test(spt)) {
    return { error_code: 'verification-failed', detail: 'MPP Stripe Credential payload.spt must be a shared payment token.' };
  }
  const created = await createAndConfirmPaymentIntent({
    tier,
    sharedPaymentToken: spt,
    idempotencyKey: `${challenge.id}_${spt}`
  });
  const intent = created.payload;
  if (!created.ok || !intent || intent.error) {
    return {
      error_code: 'verification-failed',
      detail: intent?.error?.message || 'Stripe could not confirm the Shared Payment Token.'
    };
  }
  if (!paymentIntentMatchesTier(intent, tier)) {
    return {
      error_code: 'PAYMENT_NOT_ELIGIBLE',
      detail: 'Settled PaymentIntent does not match this paid route amount.'
    };
  }
  return {
    intent,
    receipt: receiptHeader(intent.id, credential.payload && credential.payload.externalId)
  };
}

function corsAllowHeaders(extra) {
  return ['Content-Type', 'Authorization', 'Payment-Authorization', 'X-Payment-Proof', 'X-Stripe-Payment-Intent']
    .concat(extra || [])
    .join(', ');
}

module.exports = {
  REALM,
  attachStripeMpp,
  buildStripeChallenge,
  readMppCredential,
  settleMppPayment,
  receiptHeader,
  parseAuthParams,
  decodeJsonParam,
  corsAllowHeaders,
  jcs,
  APP_URL
};
