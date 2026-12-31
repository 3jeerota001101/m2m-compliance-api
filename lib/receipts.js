const crypto = require('crypto');
const { redis } = require('./kv');

function receiptIdForSession(sessionId) {
  return 'KS-2027-' + crypto.createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 12).toUpperCase();
}

function buildReceiptFromPayment({ paymentId, company, state, ats, headcount, created }) {
  return buildReceipt({
    id: paymentId,
    created: created || Math.floor(Date.now() / 1000),
    metadata: {
      company,
      state,
      ats,
      headcount: String(headcount)
    }
  });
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

const FORBIDDEN_PII_KEYS = [
  'candidate_record',
  'candidate',
  'sanitized',
  'sanitized_candidate_payload',
  'name',
  'race',
  'gender',
  'age',
  'disability',
  'salary_history'
];

function assertNoPii(record) {
  const blob = JSON.stringify(record || {});
  for (const key of FORBIDDEN_PII_KEYS) {
    if (record && Object.prototype.hasOwnProperty.call(record, key)) {
      const err = new Error('PII_STORAGE_BLOCKED');
      err.code = 'PII_STORAGE_BLOCKED';
      throw err;
    }
  }
  if (/"candidate_record"|"sanitized_candidate_payload"/.test(blob)) {
    const err = new Error('PII_STORAGE_BLOCKED');
    err.code = 'PII_STORAGE_BLOCKED';
    throw err;
  }
}

function candidateTokenId(paymentId) {
  return 'KS-CAND-' + crypto.createHash('sha256').update(String(paymentId)).digest('hex').slice(0, 12).toUpperCase();
}

function buildCandidateClearance({ paymentId, sanitized, strippedFields }) {
  const clearance_token = candidateTokenId(paymentId);
  const issued_at = new Date().toISOString();
  const sha256 = crypto.createHash('sha256').update([
    clearance_token,
    paymentId,
    (strippedFields || []).join(','),
    issued_at
  ].join('|')).digest('hex');
  return {
    clearance_token,
    sha256,
    payment_id: paymentId,
    stripped_protected_fields: strippedFields || [],
    issued_at
  };
}

async function getCandidateClearance(token) {
  const data = await redis(['GET', `candidate:${token}`]);
  return data.result ? JSON.parse(data.result) : null;
}

async function saveCandidateClearance(record) {
  assertNoPii(record);
  await redis(['SET', `candidate:${record.clearance_token}`, JSON.stringify(record)]);
  return record;
}

async function saveReceipt(record) {
  assertNoPii(record);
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
  buildReceiptFromPayment,
  getReceipt,
  getReceiptBySession,
  saveReceipt,
  candidateTokenId,
  buildCandidateClearance,
  getCandidateClearance,
  saveCandidateClearance
};
