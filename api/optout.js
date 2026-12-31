const { redis } = require('../lib/kv');
const { ISSUER } = require('../lib/canonical');
const { withLegalNotice } = require('../lib/legal');

function sendJson(res, status, payload) {
  res.setHeader('Cache-Control', 'private, no-store');
  return res.status(status).json(withLegalNotice(payload));
}

function readEmail(req) {
  const body = req.body || {};
  return String(body.email || req.query.email || '').trim().toLowerCase();
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendJson(res, 405, { error_code: 'METHOD_NOT_ALLOWED', issuer: ISSUER });
  }

  const email = readEmail(req);
  if (!email || !email.includes('@') || email.length > 320) {
    if (req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(400).send('<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0b0f19;color:#fff;padding:40px;"><h1>Unsubscribe</h1><p>Send a valid email to opt out of KorSigil outreach.</p><form method="POST"><input name="email" type="email" required> <button type="submit">Unsubscribe</button></form></body></html>');
    }
    return sendJson(res, 400, {
      status: 'EMAIL_REQUIRED',
      error_code: 'EMAIL_REQUIRED',
      issuer: ISSUER,
      detail: 'Provide email to opt out of KorSigil outreach.'
    });
  }

  try {
    await redis(['SET', `optout:${email}`, new Date().toISOString()]);
    if (req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send('<!DOCTYPE html><html><body style="font-family:sans-serif;background:#0b0f19;color:#fff;padding:40px;"><h1>Unsubscribed</h1><p>This address will not receive further KorSigil outreach email.</p></body></html>');
    }
    return sendJson(res, 200, {
      status: 'OPTED_OUT',
      email,
      issuer: ISSUER
    });
  } catch (_) {
    return sendJson(res, 503, { status: 'RECEIPT_STORE_UNAVAILABLE', error_code: 'RECEIPT_STORE_UNAVAILABLE', issuer: ISSUER });
  }
};
