const crypto = require('crypto');
const { redis } = require('./kv');

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const USDC = {
  8453: ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
  137: ['0x3c499c542cef5e3811e1192ce70d8cc03d5c3359']
};
const CHAIN_NAME = { 8453: 'base', 137: 'polygon' };
const MIN_CONFIRMATIONS = { 8453: 2, 137: 8 };

function priceUsdc() {
  const raw = String(process.env.AUDIT_PRICE_USDC || '497').trim();
  if (!/^\d+(\.\d{1,6})?$/.test(raw)) return '497';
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

function paymentRequirements() {
  const amount = priceUsdc();
  const units = usdcUnits(amount).toString();
  const payTo = recipient();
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
        min_confirmations: MIN_CONFIRMATIONS[chainId]
      });
    }
  }
  return { amount, units, payTo, accepts };
}

function machineInstruction() {
  const { amount, payTo } = paymentRequirements();
  const wallet = payTo || '<RECEIVING_WALLET_ADDRESS>';
  return `Pay ${amount} USDC on Base (chain 8453) or Polygon (chain 137) to ${wallet}, then retry POST /api/audit with header X-Payment-Proof: <tx_hash>. Or send Authorization: Bearer <API_KEY> with a prepaid key that has at least 1 audit credit.`;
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

async function verifyUsdcPayment(proof) {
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

  const required = usdcUnits(priceUsdc());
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
  return { id, credits: Number(credits.result || 0), record };
}

async function decrementCredit(keyId) {
  const data = await redis([
    'EVAL',
    "local c = tonumber(redis.call('GET', KEYS[1]) or '0'); if c < 1 then return -1 end; return redis.call('DECR', KEYS[1])",
    '1',
    `api_key:${keyId}:credits`
  ]);
  return Number(data.result);
}

async function refundCredit(keyId) {
  await redis(['INCR', `api_key:${keyId}:credits`]);
}

async function createApiKey(credits) {
  const count = Math.max(1, Math.floor(Number(credits) || 1));
  const apiKey = 'sk_live_' + crypto.randomBytes(32).toString('hex');
  const id = hashKey(apiKey);
  const record = { id, created_at: new Date().toISOString(), credits_issued: count };
  await redis(['SET', `api_key:${id}`, JSON.stringify(record)]);
  await redis(['SET', `api_key:${id}:credits`, String(count)]);
  return { api_key: apiKey, credits: count, key_id: id };
}

async function readStripeSessionKey(sessionId) {
  const data = await redis(['GET', `stripe_session_key:${sessionId}`]);
  return data.result || '';
}

async function provisionStripeApiKey(sessionId, credits) {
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

  const created = await createApiKey(credits);
  await redis(['SET', `stripe_session_key:${sessionId}`, created.api_key]);
  await redis(['SET', `stripe_provisioned:${sessionId}`, created.key_id]);
  await redis(['DEL', `stripe_provisioning:${sessionId}`]);
  return created.api_key;
}

module.exports = {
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
  createApiKey,
  provisionStripeApiKey,
  matchingUsdcAmount,
  usdcUnits
};
