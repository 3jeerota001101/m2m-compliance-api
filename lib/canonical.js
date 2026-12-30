function canonicalBaseUrl() {
  const raw = String(process.env.APP_URL || 'https://korsigil.com').trim().replace(/^['"]|['"]$/g, '').replace(/\/+$/, '');
  return /^https:\/\/[a-z0-9.-]+$/i.test(raw) ? raw : 'https://korsigil.com';
}

const APP_URL = canonicalBaseUrl();
const ISSUER = 'KorSigil Autonomous Compliance Infrastructure (' + APP_URL + ')';

module.exports = { canonicalBaseUrl, APP_URL, ISSUER };
