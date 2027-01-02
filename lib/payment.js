const crypto = require('crypto');
const { redis } = require('./kv');
const { APP_URL } = require('./canonical');

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const USDC = {
  8453: ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
  137: ['0x3c499c542cef5e3811e1192ce70d8cc03d5c3359']
};
const CHAIN_NAME = { 8453: 'base', 137: 'polygon' };
const MIN_CONFIRMATIONS = { 8453: 2, 137: 8 };

function priceUsdc() {
  const raw = String(process.env.AUDIT_PRICE_USDC || '49').trim();
  // Production may still have the retired 497 USDC default in AUDIT_PRICE_USDC.
  if (raw === '497' || !/^\d+(\.\d{1,6})?$/.test(raw)) return '49';
  return raw;
}

function screenPriceUsdc() {
  const raw = String(process.env.SCREEN_PRICE_USDC || '9').trim();
  if (!/^\d+(\.\d{1,6})?$/.test(raw)) return '9';
  return raw;
}

function guardPriceUsdc() {
  const raw = String(process.env.GUARD_PRICE_USDC || '1').trim();
  if (!/^\d+(\.\d{1,6})?$/.test(raw)) return '1';
  return raw;
}

function usdcUnits(price) {
  const [whole, frac = ''] = String(price).split('.');
  return (BigInt(whole) * 1000000n) + BigInt((frac + '000000').slice(0, 6));
}

function recipient() {
  const value = String(process.env.RECEIVING_WALLET_ADDRESS || '').trim();
  return /^0x[a-fA-F0-9]{40}$/.test(value) ? value : '';
}

function rpcUrls() {
  return [...new Set([
    process.env.RPC_URL_BASE,
    process.env.RPC_URL_POLYGON,
    process.env.RPC_URL,
    'https://mainnet.base.org',
    'https://polygon-rpc.com'
  ].map((value) => String(value || '').trim()).filter(Boolean))];
}

const STATUTORY_COPY = 'Runtime demographic isolation plus an immutable Redis receipt moat. January 1, 2027 US hiring disclosure and data-minimization enforcement is effective immediately. EU AI Act Annex III high-risk application date is December 2, 2027.';

const SCREEN_RESPONSE_SCHEMA = {
  type: 'object',
  required: ['clearance_token', 'sha256_attestation_hash', 'public_verification_url', 'sanitized_candidate_payload'],
  properties: {
    status: { const: 'CLEARED' },
    clearance_token: { type: 'string' },
    sha256_attestation_hash: { type: 'string' },
    public_verification_url: { type: 'string', format: 'uri' },
    sanitized_candidate_payload: { type: 'object' },
    stripped_protected_fields: { type: 'array', items: { type: 'string' } }
  }
};

const AUDIT_RESPONSE_SCHEMA = {
  type: 'object',
  required: ['compliance_receipt_id', 'sha256_attestation_hash', 'public_verification_url'],
  properties: {
    status: { const: 'COMPLIANT_VERIFIED' },
    compliance_receipt_id: { type: 'string' },
    sha256_attestation_hash: { type: 'string' },
    public_verification_url: { type: 'string', format: 'uri' },
    statutory_notices: { type: 'object' },
    sb464_firewall: { type: 'object' }
  }
};

const SCREEN_INPUT = {
  type: 'http',
  method: 'POST',
  discoverable: true,
  bodyType: 'json',
  body: {
    candidate_record: {
      name: 'Jane Doe',
      role: 'Analyst'
    }
  }
};

const AUDIT_INPUT = {
  type: 'http',
  method: 'POST',
  discoverable: true,
  bodyType: 'json',
  body: {
    company: 'Acme Tech Inc',
    state: 'CA',
    headcount: 150,
    ats: 'Greenhouse'
  }
};

const GUARD_RESPONSE_SCHEMA = {
  type: 'object',
  required: ['sanitized_payload', 'redactions_summary', 'commitment_flags', 'guard_receipt_id', 'sha256_attestation_hash', 'public_verification_url'],
  properties: {
    status: { const: 'GUARDED' },
    sanitized_payload: {},
    redactions_summary: { type: 'object' },
    commitment_flags: { type: 'array' },
    guard_receipt_id: { type: 'string' },
    sha256_attestation_hash: { type: 'string' },
    public_verification_url: { type: 'string', format: 'uri' }
  }
};

const GUARD_INPUT = {
  type: 'http',
  method: 'POST',
  discoverable: true,
  bodyType: 'json',
  body: {
    payload: 'Please email jane@example.com about the order.',
    context: { block_commitments: true }
  }
};

const BAZAAR_POST_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: {
    input: {
      type: 'object',
      properties: {
        type: { type: 'string', const: 'http' },
        method: { type: 'string', enum: ['POST', 'PUT', 'PATCH'] },
        bodyType: { type: 'string', enum: ['json', 'form-data', 'text'] },
        body: { type: 'object' }
      },
      required: ['type', 'method', 'bodyType', 'body']
    },
    output: {
      type: 'object',
      properties: {
        type: { type: 'string' },
        schema: { type: 'object' }
      },
      required: ['type']
    }
  },
  required: ['input']
};

function bazaarOutputSchema(input, responseSchema) {
  return {
    input,
    output: {
      type: 'json',
      schema: responseSchema
    }
  };
}

function bazaarExtension(input, responseSchema) {
  return {
    info: {
      input,
      output: {
        type: 'json',
        schema: responseSchema
      }
    },
    schema: BAZAAR_POST_SCHEMA
  };
}

function bazaarDiscovery(tier) {
  if (tier === 'screen') {
    return {
      resource: `${APP_URL}/api/screen-candidate`,
      description: `KorSigil $9 live per-candidate PII isolation. ${STATUTORY_COPY}`,
      mimeType: 'application/json',
      outputSchema: bazaarOutputSchema(SCREEN_INPUT, SCREEN_RESPONSE_SCHEMA),
      bazaar: bazaarExtension(SCREEN_INPUT, SCREEN_RESPONSE_SCHEMA)
    };
  }
  if (tier === 'guard') {
    return {
      resource: `${APP_URL}/api/guard-outbound`,
      description: `KorSigil $1 outbound PII and prompt redaction firewall. ${STATUTORY_COPY}`,
      mimeType: 'application/json',
      outputSchema: bazaarOutputSchema(GUARD_INPUT, GUARD_RESPONSE_SCHEMA),
      bazaar: bazaarExtension(GUARD_INPUT, GUARD_RESPONSE_SCHEMA)
    };
  }
  return {
    resource: `${APP_URL}/api/audit`,
    description: `KorSigil $49 statutory notice formatting. ${STATUTORY_COPY}`,
    mimeType: 'application/json',
    outputSchema: bazaarOutputSchema(AUDIT_INPUT, AUDIT_RESPONSE_SCHEMA),
    bazaar: bazaarExtension(AUDIT_INPUT, AUDIT_RESPONSE_SCHEMA)
  };
}

function paymentRequirements(amountUsdc, discovery) {
  const amount = amountUsdc || priceUsdc();
  const units = usdcUnits(amount).toString();
  const payTo = recipient();
  const meta = discovery && typeof discovery === 'object' ? discovery : {};
  const accepts = [];
  if (payTo) {
    for (const chainId of [8453, 137]) {
      accepts.push({
        scheme: 'exact',
        network: CHAIN_NAME[chainId],
        chain_id: chainId,
        maxAmountRequired: units,
        amount_usdc: amount,
        asset: 'USDC',
        asset_contract: USDC[chainId][0],
        payTo,
        decimals: 6,
        min_confirmations: MIN_CONFIRMATIONS[chainId],
        resource: meta.resource,
        description: meta.description,
        mimeType: meta.mimeType || 'application/json',
        outputSchema: meta.outputSchema || null,
        maxTimeoutSeconds: 60
      });
    }
  }
  return { amount, units, payTo, accepts };
}

function bazaarChallenge(amountUsdc, tier) {
  const discovery = bazaarDiscovery(tier);
  const requirements = paymentRequirements(amountUsdc, discovery);
  const baseAccept = requirements.accepts.find((item) => item.network === 'base') || requirements.accepts[0] || {};
  const challenge = {
    x402Version: 1,
    error: 'Payment required',
    resource: discovery.resource,
    description: discovery.description,
    mimeType: discovery.mimeType,
    outputSchema: discovery.outputSchema,
    payTo: requirements.payTo || baseAccept.payTo || null,
    maxAmountRequired: requirements.units,
    network: 'base',
    accepts: requirements.accepts,
    extensions: {
      bazaar: discovery.bazaar
    }
  };
  return {
    ...requirements,
    discovery,
    challenge,
    headerValue: Buffer.from(JSON.stringify(challenge)).toString('base64')
  };
}

function machineInstruction(options = {}) {
  const amount = options.amount || priceUsdc();
  const path = options.path || '/api/audit';
  const { payTo } = paymentRequirements(amount);
  const wallet = payTo || '<RECEIVING_WALLET_ADDRESS>';
  const cents = options.amountCents || (amount === screenPriceUsdc() ? 900 : (amount === guardPriceUsdc() ? 100 : 4900));
  return `Pay ${amount} USDC on Base (chain 8453) or Polygon (chain 137) to ${wallet}, then retry POST ${path} with header X-Payment-Proof: <tx_hash>. Or answer the WWW-Authenticate Payment stripe Challenge with a Shared Payment Token and retry with Authorization: Payment <credential>. Or POST https://korsigil.com/api/pay/stripe-intent with { payment_method_id } or { shared_payment_token } to settle ${cents} cents off-session, then retry with header X-Stripe-Payment-Intent: <pi_id>. Or send Authorization: Bearer <API_KEY> with a prepaid key that has the required credit.`;
}

function hashKey(apiKey) {
  return crypto.createHash('sha256').update(String(apiKey)).digest('hex');
}

function readBearer(req) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : '';
}

function readPaymentProof(req) {
  return String(req.headers['x-payment-proof'] || '').trim();
}

function readStripePaymentIntent(req) {
  return String(req.headers['x-stripe-payment-intent'] || '').trim();
}

function isPaymentIntentId(value) {
  return /^pi_[A-Za-z0-9]+$/.test(String(value || ''));
}

function parseProof(proof) {
  const value = String(proof || '').trim();
  const named = value.match(/^(base|polygon|8453|137):(0x[a-fA-F0-9]{64})$/i);
  if (named) {
    const chain = named[1].toLowerCase();
    const chainId = chain === 'base' || chain === '8453' ? 8453 : 137;
    return { chainId, hash: named[2].toLowerCase() };
  }
  if (/^0x[a-fA-F0-9]{64}$/.test(value)) return { chainId: null, hash: value.toLowerCase() };
  return null;
}

async function rpc(url, method, params) {
  let res;
  let data;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    });
    data = await res.json();
  } catch (_) {
    const err = new Error('RPC_UNAVAILABLE');
    err.code = 'RPC_UNAVAILABLE';
    throw err;
  }
  if (!res.ok || !data || data.error) {
    const err = new Error('RPC_UNAVAILABLE');
    err.code = 'RPC_UNAVAILABLE';
    throw err;
  }
  return data.result;
}

function topicAddress(topic) {
  return '0x' + String(topic || '').slice(-40).toLowerCase();
}

function matchingUsdcAmount(receipt, chainId, payTo) {
  const contracts = USDC[chainId] || [];
  let total = 0n;
  for (const log of receipt.logs || []) {
    const address = String(log.address || '').toLowerCase();
    if (!contracts.includes(address)) continue;
    if (!Array.isArray(log.topics) || String(log.topics[0] || '').toLowerCase() !== TRANSFER_TOPIC) continue;
    if (topicAddress(log.topics[2]) !== payTo.toLowerCase()) continue;
    total += BigInt(log.data || '0x0');
  }
  return total;
}

async function verifyUsdcPayment(proof, amountUsdc) {
  const parsed = parseProof(proof);
  if (!parsed) {
    const err = new Error('X-Payment-Proof must be a transaction hash, optionally prefixed with base: or polygon:.');
    err.code = 'PAYMENT_PROOF_INVALID';
    throw err;
  }
  const payTo = recipient();
  const urls = rpcUrls();
  if (!payTo || urls.length === 0) {
    const err = new Error('CRYPTO_RAIL_UNAVAILABLE');
    err.code = 'CRYPTO_RAIL_UNAVAILABLE';
    throw err;
  }

  const required = usdcUnits(amountUsdc || priceUsdc());
  let sawReceipt = false;
  let rpcOk = false;
  for (const url of urls) {
    try {
      const chainHex = await rpc(url, 'eth_chainId', []);
      const chainId = Number.parseInt(chainHex, 16);
      if (parsed.chainId && parsed.chainId !== chainId) continue;
      if (!USDC[chainId]) continue;
      rpcOk = true;
      const receipt = await rpc(url, 'eth_getTransactionReceipt', [parsed.hash]);
      if (!receipt) continue;
      sawReceipt = true;
      if (String(receipt.status).toLowerCase() !== '0x1') {
        const err = new Error('Transaction did not succeed.');
        err.code = 'PAYMENT_PROOF_INVALID';
        throw err;
      }
      const headHex = await rpc(url, 'eth_blockNumber', []);
      const confirmations = Number.parseInt(headHex, 16) - Number.parseInt(receipt.blockNumber, 16) + 1;
      const needed = Number(process.env.MIN_CONFIRMATIONS || MIN_CONFIRMATIONS[chainId]);
      if (confirmations < needed) {
        const err = new Error(`Transaction has ${confirmations} confirmations; ${needed} required.`);
        err.code = 'PAYMENT_UNCONFIRMED';
        throw err;
      }
      const paid = matchingUsdcAmount(receipt, chainId, payTo);
      if (paid < required) {
        const err = new Error('Transaction does not transfer the required USDC amount to the receiving wallet.');
        err.code = 'PAYMENT_PROOF_INVALID';
        throw err;
      }
      return { hash: parsed.hash, chainId, paid_units: paid.toString() };
    } catch (err) {
      if (err.code === 'PAYMENT_PROOF_INVALID' || err.code === 'PAYMENT_UNCONFIRMED') throw err;
    }
  }

  if (!rpcOk) {
    const err = new Error('RPC_UNAVAILABLE');
    err.code = 'RPC_UNAVAILABLE';
    throw err;
  }
  const err = new Error(sawReceipt ? 'Transaction is not a qualifying USDC payment.' : 'Transaction receipt was not found on Base or Polygon.');
  err.code = sawReceipt ? 'PAYMENT_PROOF_INVALID' : 'PAYMENT_UNCONFIRMED';
  throw err;
}

async function claimTxHash(hash) {
  const data = await redis(['SET', `used_tx:${hash}`, '1', 'NX']);
  return data.result === 'OK';
}

async function releaseTxHash(hash) {
  await redis(['DEL', `used_tx:${hash}`]);
}

async function lookupApiKey(apiKey) {
  if (!/^sk_live_[a-f0-9]{64}$/.test(apiKey)) return null;
  const id = hashKey(apiKey);
  const data = await redis(['GET', `api_key:${id}`]);
  if (!data.result) return null;
  const record = JSON.parse(data.result);
  const credits = await redis(['GET', `api_key:${id}:credits`]);
  const screens = await redis(['GET', `api_key:${id}:screens`]);
  const guards = await redis(['GET', `api_key:${id}:guards`]);
  const unlimitedGuards = Boolean(record.unlimited_guards)
    || record.plan === 'enterprise'
    || (record.unlimited_audits && record.unlimited_screens);
  let guardCount = unlimitedGuards ? 999999 : Number(guards.result || 0);
  if (!unlimitedGuards && guards.result == null && record.plan === 'growth') guardCount = 250;
  return {
    id,
    credits: record.unlimited_audits ? 999999 : Number(credits.result || 0),
    screens: record.unlimited_screens ? 999999 : Number(screens.result || 0),
    guards: guardCount,
    unlimited_audits: Boolean(record.unlimited_audits),
    unlimited_screens: Boolean(record.unlimited_screens),
    unlimited_guards: unlimitedGuards,
    plan: record.plan || 'audit',
    webhook_priority: Boolean(record.webhook_priority),
    record
  };
}

async function readKeyRecord(keyId) {
  const data = await redis(['GET', `api_key:${keyId}`]);
  return data.result ? JSON.parse(data.result) : null;
}

async function decrementCredit(keyId) {
  const record = await readKeyRecord(keyId);
  if (record && record.unlimited_audits) return 999999;
  const data = await redis([
    'EVAL',
    "local c = tonumber(redis.call('GET', KEYS[1]) or '0'); if c < 1 then return -1 end; return redis.call('DECR', KEYS[1])",
    '1',
    `api_key:${keyId}:credits`
  ]);
  return Number(data.result);
}

async function refundCredit(keyId) {
  const record = await readKeyRecord(keyId);
  if (record && record.unlimited_audits) return;
  await redis(['INCR', `api_key:${keyId}:credits`]);
}

async function decrementScreenCredit(keyId) {
  const record = await readKeyRecord(keyId);
  if (record && record.unlimited_screens) return 999999;
  const data = await redis([
    'EVAL',
    "local c = tonumber(redis.call('GET', KEYS[1]) or '0'); if c < 1 then return -1 end; return redis.call('DECR', KEYS[1])",
    '1',
    `api_key:${keyId}:screens`
  ]);
  return Number(data.result);
}

async function refundScreenCredit(keyId) {
  const record = await readKeyRecord(keyId);
  if (record && record.unlimited_screens) return;
  await redis(['INCR', `api_key:${keyId}:screens`]);
}

function keyHasUnlimitedGuards(record) {
  return Boolean(record && (
    record.unlimited_guards
    || record.plan === 'enterprise'
    || (record.unlimited_audits && record.unlimited_screens)
  ));
}

async function decrementGuardCredit(keyId) {
  const record = await readKeyRecord(keyId);
  if (keyHasUnlimitedGuards(record)) return 999999;
  if (record && record.plan === 'growth') {
    const current = await redis(['GET', `api_key:${keyId}:guards`]);
    if (current.result == null) await redis(['SET', `api_key:${keyId}:guards`, '250']);
  }
  const data = await redis([
    'EVAL',
    "local c = tonumber(redis.call('GET', KEYS[1]) or '0'); if c < 1 then return -1 end; return redis.call('DECR', KEYS[1])",
    '1',
    `api_key:${keyId}:guards`
  ]);
  return Number(data.result);
}

async function refundGuardCredit(keyId) {
  const record = await readKeyRecord(keyId);
  if (keyHasUnlimitedGuards(record)) return;
  await redis(['INCR', `api_key:${keyId}:guards`]);
}

async function createApiKey(credits, extra = {}) {
  const screens = Math.max(0, Math.floor(Number(extra.screens) || 0));
  const guards = Math.max(0, Math.floor(Number(extra.guards) || 0));
  let count = Math.max(0, Math.floor(Number(credits) || 0));
  if (count < 1 && screens < 1 && guards < 1 && !extra.unlimitedAudits && !extra.unlimitedScreens && !extra.unlimitedGuards) count = 1;
  const apiKey = 'sk_live_' + crypto.randomBytes(32).toString('hex');
  const id = hashKey(apiKey);
  const record = {
    id,
    created_at: new Date().toISOString(),
    credits_issued: count,
    screens_issued: screens,
    guards_issued: guards,
    plan: extra.plan || 'audit',
    unlimited_audits: Boolean(extra.unlimitedAudits),
    unlimited_screens: Boolean(extra.unlimitedScreens),
    unlimited_guards: Boolean(extra.unlimitedGuards),
    webhook_priority: Boolean(extra.webhookPriority),
    stripe_customer_id: extra.customerId || '',
    stripe_subscription_id: extra.subscriptionId || ''
  };
  await redis(['SET', `api_key:${id}`, JSON.stringify(record)]);
  await redis(['SET', `api_key:${id}:credits`, String(count)]);
  await redis(['SET', `api_key:${id}:screens`, String(screens)]);
  await redis(['SET', `api_key:${id}:guards`, String(extra.unlimitedGuards ? 999999 : guards)]);
  if (extra.paymentIntentId) {
    await redis(['SET', `api_key_pi:${id}`, extra.paymentIntentId]);
  }
  return { api_key: apiKey, credits: count, screens, guards, key_id: id };
}

async function readStripeSessionKey(sessionId) {
  const data = await redis(['GET', `stripe_session_key:${sessionId}`]);
  return data.result || '';
}

async function provisionStripeApiKey(sessionId, credits, extra = {}) {
  const existing = await readStripeSessionKey(sessionId);
  if (existing) return existing;

  const lock = await redis(['SET', `stripe_provisioning:${sessionId}`, '1', 'NX']);
  if (lock.result !== 'OK') {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const key = await readStripeSessionKey(sessionId);
      if (key) return key;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const waited = await readStripeSessionKey(sessionId);
    if (waited) return waited;
  }

  const created = await createApiKey(credits, extra);
  await redis(['SET', `stripe_session_key:${sessionId}`, created.api_key]);
  await redis(['SET', `stripe_provisioned:${sessionId}`, created.key_id]);
  await redis(['DEL', `stripe_provisioning:${sessionId}`]);
  return created.api_key;
}

async function refillPlanCredits(keyId, plan) {
  const record = await readKeyRecord(keyId);
  if (!record) return null;
  record.plan = plan.id;
  record.unlimited_audits = Boolean(plan.unlimitedAudits);
  record.unlimited_screens = Boolean(plan.unlimitedScreens);
  record.unlimited_guards = Boolean(plan.unlimitedGuards);
  record.webhook_priority = Boolean(plan.webhookPriority);
  record.credits_issued = plan.audits;
  record.screens_issued = plan.screens;
  record.guards_issued = plan.guards;
  record.refilled_at = new Date().toISOString();
  await redis(['SET', `api_key:${keyId}`, JSON.stringify(record)]);
  await redis(['SET', `api_key:${keyId}:credits`, String(plan.unlimitedAudits ? 999999 : plan.audits)]);
  await redis(['SET', `api_key:${keyId}:screens`, String(plan.unlimitedScreens ? 999999 : plan.screens)]);
  await redis(['SET', `api_key:${keyId}:guards`, String(plan.unlimitedGuards ? 999999 : (plan.guards || 0))]);
  return record;
}

async function readMappedKeyId(kind, id) {
  if (!id) return '';
  const data = await redis(['GET', `${kind}:${id}`]);
  return data.result || '';
}

async function provisionSubscriptionKey({ sessionId, subscriptionId, customerId, plan }) {
  const existingSession = sessionId ? await readStripeSessionKey(sessionId) : '';
  if (existingSession) return existingSession;
  const mappedId = (await readMappedKeyId('stripe_sub', subscriptionId))
    || (await readMappedKeyId('stripe_cus', customerId));
  if (mappedId) {
    const mappedKey = await redis(['GET', `api_key_plain:${mappedId}`]);
    if (mappedKey.result) {
      if (sessionId) await redis(['SET', `stripe_session_key:${sessionId}`, mappedKey.result]);
      await refillPlanCredits(mappedId, plan);
      return mappedKey.result;
    }
  }

  const created = await createApiKey(plan.audits, {
    screens: plan.screens,
    guards: plan.guards,
    plan: plan.id,
    unlimitedAudits: plan.unlimitedAudits,
    unlimitedScreens: plan.unlimitedScreens,
    unlimitedGuards: plan.unlimitedGuards,
    webhookPriority: plan.webhookPriority,
    customerId,
    subscriptionId
  });
  await redis(['SET', `api_key_plain:${created.key_id}`, created.api_key]);
  if (sessionId) await redis(['SET', `stripe_session_key:${sessionId}`, created.api_key]);
  if (subscriptionId) await redis(['SET', `stripe_sub:${subscriptionId}`, created.key_id]);
  if (customerId) await redis(['SET', `stripe_cus:${customerId}`, created.key_id]);
  return created.api_key;
}

async function refillSubscriptionCredits({ invoiceId, subscriptionId, customerId, plan }) {
  const claimed = await redis(['SET', `invoice_paid:${invoiceId}`, '1', 'NX']);
  if (claimed.result !== 'OK') {
    const existing = (await readMappedKeyId('stripe_sub', subscriptionId))
      || (await readMappedKeyId('stripe_cus', customerId));
    return { refilled: false, key_id: existing || null };
  }
  let keyId = (await readMappedKeyId('stripe_sub', subscriptionId))
    || (await readMappedKeyId('stripe_cus', customerId));
  if (!keyId) {
    await provisionSubscriptionKey({ subscriptionId, customerId, plan });
    keyId = (await readMappedKeyId('stripe_sub', subscriptionId))
      || (await readMappedKeyId('stripe_cus', customerId));
  } else {
    await refillPlanCredits(keyId, plan);
  }
  return { refilled: true, key_id: keyId || null };
}

async function readPaymentIntentState(piId) {
  const data = await redis(['GET', `used_pi:${piId}`]);
  return data.result || '';
}

async function markPaymentIntentSettled(piId) {
  await redis(['SET', `used_pi:${piId}`, 'settled', 'NX']);
}

async function claimPaymentIntent(piId) {
  const data = await redis([
    'EVAL',
    "local v = redis.call('GET', KEYS[1]); if v == 'consumed' then return 0 end; redis.call('SET', KEYS[1], 'consumed'); return 1",
    '1',
    `used_pi:${piId}`
  ]);
  return Number(data.result) === 1;
}

async function releasePaymentIntent(piId) {
  const minted = await redis(['GET', `stripe_pi_key:${piId}`]);
  if (minted.result) await redis(['SET', `used_pi:${piId}`, 'settled']);
  else await redis(['DEL', `used_pi:${piId}`]);
}

async function readStripePaymentIntentKey(piId) {
  const data = await redis(['GET', `stripe_pi_key:${piId}`]);
  return data.result || '';
}

async function provisionStripePaymentIntent(piId, { credits = 0, screens = 0, guards = 0, plan } = {}) {
  const existing = await readStripePaymentIntentKey(piId);
  if (existing) {
    await markPaymentIntentSettled(piId);
    return existing;
  }

  const lock = await redis(['SET', `stripe_pi_provisioning:${piId}`, '1', 'NX']);
  if (lock.result !== 'OK') {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const key = await readStripePaymentIntentKey(piId);
      if (key) return key;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const waited = await readStripePaymentIntentKey(piId);
    if (waited) return waited;
  }

  const created = await createApiKey(credits, { screens, guards, plan, paymentIntentId: piId });
  await redis(['SET', `stripe_pi_key:${piId}`, created.api_key]);
  await redis(['SET', `stripe_pi_provisioned:${piId}`, created.key_id]);
  await redis(['SET', `used_pi:${piId}`, 'settled']);
  await redis(['DEL', `stripe_pi_provisioning:${piId}`]);
  return created.api_key;
}

async function consumeMintedKeyCredit(piId, kind) {
  const data = await redis(['GET', `stripe_pi_provisioned:${piId}`]);
  const keyId = data.result;
  if (!keyId) return;
  if (kind === 'screen') await decrementScreenCredit(keyId);
  else if (kind === 'guard') await decrementGuardCredit(keyId);
  else await decrementCredit(keyId);
}

async function consumeLinkedPaymentIntent(keyId) {
  const data = await redis(['GET', `api_key_pi:${keyId}`]);
  if (data.result) await claimPaymentIntent(data.result);
}

module.exports = {
  priceUsdc,
  screenPriceUsdc,
  guardPriceUsdc,
  paymentRequirements,
  bazaarDiscovery,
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
  decrementCredit,
  refundCredit,
  decrementScreenCredit,
  refundScreenCredit,
  decrementGuardCredit,
  refundGuardCredit,
  createApiKey,
  provisionStripeApiKey,
  provisionSubscriptionKey,
  refillPlanCredits,
  refillSubscriptionCredits,
  provisionStripePaymentIntent,
  readPaymentIntentState,
  markPaymentIntentSettled,
  claimPaymentIntent,
  releasePaymentIntent,
  consumeMintedKeyCredit,
  consumeLinkedPaymentIntent,
  matchingUsdcAmount,
  usdcUnits
};
