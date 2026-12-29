const crypto = require('crypto');

function storeUrl() {
  return process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
}

function storeToken() {
  return process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
}

function assertStoreConfig() {
  if (!storeUrl() || !storeToken()) {
    const err = new Error('RECEIPT_STORE_UNAVAILABLE');
    err.code = 'RECEIPT_STORE_UNAVAILABLE';
    throw err;
  }
}

async function redis(command) {
  assertStoreConfig();
  const res = await fetch(storeUrl(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${storeToken()}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(command)
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    const err = new Error('RECEIPT_STORE_UNAVAILABLE');
    err.code = 'RECEIPT_STORE_UNAVAILABLE';
    throw err;
  }
  return data;
}

function receiptIdForSession(sessionId) {
  return 'KS-2027-' + crypto.createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 12).toUpperCase();
}

function buildReceipt(session) {
  const receipt_id = receiptIdForSession(session.id);
  const issued_at = new Date(Number(session.created) * 1000).toISOString();
  const company = String(session.metadata?.company || '').slice(0, 500);
  const state = String(session.metadata?.state || '').toUpperCase();
  const ats = String(session.metadata?.ats || '').slice(0, 100);
  const headcount = Math.max(Number(session.metadata?.headcount) || 1, 1);
  const sha256 = crypto.createHash('sha256').update([
    receipt_id,
    company,
    state,
    ats,
    String(headcount),
    session.id,
    issued_at
  ].join('|')).digest('hex');
  return {
    receipt_id,
    sha256,
    payment_session_id: session.id,
    company,
    state,
    ats,
    headcount,
    amount_total: 49700,
    issued_at
  };
}

async function getReceipt(receiptId) {
  const data = await redis(['GET', `receipt:${receiptId}`]);
  return data.result ? JSON.parse(data.result) : null;
}

async function getReceiptBySession(sessionId) {
  const data = await redis(['GET', `session:${sessionId}`]);
  if (!data.result) return null;
  return getReceipt(data.result);
}

async function saveReceipt(record) {
  const data = await redis([
    ['SET', `receipt:${record.receipt_id}`, JSON.stringify(record)],
    ['SET', `session:${record.payment_session_id}`, record.receipt_id]
  ]);
  const rows = Array.isArray(data) ? data : [data];
  if (rows.some((row) => row.error)) {
    const err = new Error('RECEIPT_STORE_UNAVAILABLE');
    err.code = 'RECEIPT_STORE_UNAVAILABLE';
    throw err;
  }
  return record;
}

module.exports = {
  receiptIdForSession,
  buildReceipt,
  getReceipt,
  getReceiptBySession,
  saveReceipt
};
