const crypto = require('crypto');

const COOKIE_NAME = 'ks_admin_monitor';

function adminSecret() {
  return String(process.env.ADMIN_SECRET || '').trim();
}

function timingSafeEqualText(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8');
  const b = Buffer.from(String(right || ''), 'utf8');
  if (a.length !== b.length) {
    crypto.timingSafeEqual(a, Buffer.alloc(a.length));
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function cookieToken(secret) {
  return crypto.createHmac('sha256', secret).update('korsigil-monitor-v1').digest('hex');
}

function readCookie(req, name) {
  const header = String((req.headers && req.headers.cookie) || '');
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${name}=`)) continue;
    return decodeURIComponent(trimmed.slice(name.length + 1));
  }
  return '';
}

function readProvidedSecret(req) {
  const header = String((req.headers && req.headers.authorization) || '');
  const bearer = header.match(/^Bearer\s+(\S+)$/i);
  if (bearer && bearer[1]) return bearer[1];
  const headerSecret = String((req.headers && req.headers['x-admin-secret']) || '');
  if (headerSecret) return headerSecret;
  const body = req.body;
  if (body && typeof body === 'object' && !Buffer.isBuffer(body) && body.secret) {
    return String(body.secret);
  }
  if (typeof body === 'string' && body.trim()) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && parsed.secret) return String(parsed.secret);
    } catch (_) {
      const params = new URLSearchParams(body);
      if (params.get('secret')) return String(params.get('secret'));
    }
  }
  return '';
}

function authorized(req) {
  const secret = adminSecret();
  if (!secret) return false;
  const provided = readProvidedSecret(req);
  if (provided && timingSafeEqualText(provided, secret)) return true;
  const cookie = readCookie(req, COOKIE_NAME);
  return Boolean(cookie) && timingSafeEqualText(cookie, cookieToken(secret));
}

function sessionCookie(secret) {
  return `${COOKIE_NAME}=${cookieToken(secret)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`;
}

function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

module.exports = {
  COOKIE_NAME,
  adminSecret,
  authorized,
  readProvidedSecret,
  sessionCookie,
  clearCookie,
  cookieToken,
  timingSafeEqualText
};
