const { createApiKey } = require('../../lib/payment');
const monitor = require('../../lib/admin-monitor');

function isMonitorRequest(req) {
  const query = req.query || {};
  if (String(query.monitor || '') === '1') return true;
  return /(?:\?|&)monitor=1(?:&|$)/.test(String(req.url || ''));
}

function authorized(req) {
  const secret = process.env.ADMIN_SECRET || '';
  if (!secret) return false;
  const header = String(req.headers.authorization || '');
  const bearer = header.match(/^Bearer\s+(\S+)$/i);
  const provided = (bearer && bearer[1]) || String(req.headers['x-admin-secret'] || '');
  return provided.length > 0 && provided === secret;
}

module.exports = async (req, res) => {
  if (isMonitorRequest(req)) return monitor(req, res);
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return res.status(405).json({ error_code: 'METHOD_NOT_ALLOWED' });
  if (!process.env.ADMIN_SECRET) return res.status(503).json({ error_code: 'ADMIN_UNAVAILABLE' });
  if (!authorized(req)) return res.status(401).json({ error_code: 'ADMIN_UNAUTHORIZED' });

  const credits = Number((req.body || {}).credits || 1);
  if (!Number.isFinite(credits) || credits < 1 || credits > 100000) {
    return res.status(400).json({ error_code: 'INVALID_CREDITS' });
  }

  try {
    const created = await createApiKey(credits);
    return res.status(200).json({
      api_key: created.api_key,
      credits: created.credits,
      key_id: created.key_id
    });
  } catch (_) {
    return res.status(503).json({ error_code: 'RECEIPT_STORE_UNAVAILABLE' });
  }
};
