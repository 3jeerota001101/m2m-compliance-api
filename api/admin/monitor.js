const { APP_URL } = require('../../lib/canonical');
const { snapshot, funnel, KINDS } = require('../../lib/monitor');
const {
  adminSecret,
  authorized,
  readProvidedSecret,
  sessionCookie,
  clearCookie,
  timingSafeEqualText
} = require('../../lib/admin-auth');

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function wantsJson(req) {
  const accept = String(req.headers.accept || '');
  return accept.includes('application/json') && !accept.includes('text/html');
}

function sendHtml(res, status, html) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');
  return res.status(status).send(html);
}

function sendJson(res, status, payload) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  return res.status(status).json(payload);
}

function shell(title, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>${escapeHtml(title)}</title>
  <link rel="canonical" href="${APP_URL}/admin/monitor">
</head>
<body style="margin:0;font-family:Georgia,serif;background:#0b0f19;color:#f8fafc;">
  <main style="max-width:960px;margin:48px auto;padding:32px;border:1px solid #1e293b;background:#111827;">
    <p style="color:#38bdf8;letter-spacing:.12em;text-transform:uppercase;font-size:12px;">KorSigil private monitor</p>
    ${body}
  </main>
</body>
</html>`;
}

function loginPage(error) {
  return shell('KorSigil monitor', `
    <h1 style="margin:8px 0 16px;">Owner monitor</h1>
    <p>This page is private. Enter the existing admin secret to see machine activity counts.</p>
    ${error ? `<p style="color:#fdba74;">${escapeHtml(error)}</p>` : ''}
    <form method="POST" action="/admin/monitor" style="margin-top:24px;">
      <label for="secret" style="display:block;color:#94a3b8;font-size:12px;letter-spacing:.04em;text-transform:uppercase;">Admin secret</label>
      <input id="secret" name="secret" type="password" autocomplete="current-password" required
        style="margin-top:8px;width:100%;max-width:420px;padding:10px;background:#0b0f19;color:#f8fafc;border:1px solid #334155;">
      <div style="margin-top:16px;">
        <button type="submit" style="padding:10px 16px;background:#0ea5e9;color:#0b0f19;border:0;font-weight:700;">Open monitor</button>
      </div>
    </form>
  `);
}

function dashboardPage(data) {
  const flow = funnel(data.counts);
  const rows = KINDS.map((kind) => (
    `<tr>
      <td style="padding:8px 12px;border-bottom:1px solid #1e293b;">${escapeHtml(kind.label)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #1e293b;">${escapeHtml(kind.id)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #1e293b;text-align:right;">${Number(data.counts[kind.id] || 0)}</td>
    </tr>`
  )).join('');
  const events = (data.events || []).map((event) => (
    `<tr>
      <td style="padding:8px 12px;border-bottom:1px solid #1e293b;white-space:nowrap;">${escapeHtml(event.ts)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #1e293b;">${escapeHtml(event.kind)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #1e293b;">${escapeHtml(event.method)} ${escapeHtml(event.path)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #1e293b;">${escapeHtml(event.status)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #1e293b;">${escapeHtml(event.ua || '—')}</td>
    </tr>`
  )).join('') || `<tr><td colspan="5" style="padding:12px;">No events recorded yet.</td></tr>`;
  const notes = flow.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('');
  return shell('KorSigil monitor', `
    <h1 style="margin:8px 0 16px;">Machine activity</h1>
    <p>Counts omit applicant records, payment proofs, API keys, and receipt ids.</p>
    <p>
      Discovery ${flow.discovery}
      · Preview ${flow.preview}
      · Unpaid 402 ${flow.challenges}
      · Paid settlements ${flow.settlements}
      · Verify ${Number(data.counts.verify || 0)}
    </p>
    <h2>Where to improve</h2>
    <ul>${notes}</ul>
    <h2>Counts</h2>
    <table style="width:100%;border-collapse:collapse;margin-top:8px;">
      <thead>
        <tr>
          <th align="left" style="padding:8px 12px;border-bottom:1px solid #334155;">Surface</th>
          <th align="left" style="padding:8px 12px;border-bottom:1px solid #334155;">Kind</th>
          <th align="right" style="padding:8px 12px;border-bottom:1px solid #334155;">Count</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <h2>Recent events</h2>
    <table style="width:100%;border-collapse:collapse;margin-top:8px;font-size:14px;">
      <thead>
        <tr>
          <th align="left" style="padding:8px 12px;border-bottom:1px solid #334155;">Time (UTC)</th>
          <th align="left" style="padding:8px 12px;border-bottom:1px solid #334155;">Kind</th>
          <th align="left" style="padding:8px 12px;border-bottom:1px solid #334155;">Request</th>
          <th align="left" style="padding:8px 12px;border-bottom:1px solid #334155;">Status</th>
          <th align="left" style="padding:8px 12px;border-bottom:1px solid #334155;">User agent</th>
        </tr>
      </thead>
      <tbody>${events}</tbody>
    </table>
    <form method="POST" action="/admin/monitor" style="margin-top:28px;">
      <input type="hidden" name="logout" value="1">
      <button type="submit" style="padding:8px 12px;background:#1e293b;color:#f8fafc;border:1px solid #334155;">Sign out</button>
    </form>
  `);
}

async function readRawBody(req) {
  if (req.body != null) return req.body;
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') return '';
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks.map((chunk) => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))).toString('utf8');
}

async function readBody(req) {
  const raw = await readRawBody(req);
  if (raw && typeof raw === 'object' && !Buffer.isBuffer(raw)) return raw;
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch (_) {
    return Object.fromEntries(new URLSearchParams(text));
  }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (!adminSecret()) {
    return wantsJson(req)
      ? sendJson(res, 503, { error_code: 'ADMIN_UNAVAILABLE' })
      : sendHtml(res, 503, loginPage('Admin secret is not configured.'));
  }

  const body = await readBody(req);
  req.body = body;
  if (req.method === 'POST' && String(body.logout || '') === '1') {
    res.setHeader('Set-Cookie', clearCookie());
    return sendHtml(res, 401, loginPage('Signed out.'));
  }

  if (req.method === 'POST') {
    const provided = readProvidedSecret(req) || String(body.secret || '');
    if (!provided || !timingSafeEqualText(provided, adminSecret())) {
      return wantsJson(req)
        ? sendJson(res, 401, { error_code: 'ADMIN_UNAUTHORIZED' })
        : sendHtml(res, 401, loginPage('Admin secret was not accepted.'));
    }
    res.setHeader('Set-Cookie', sessionCookie(adminSecret()));
  } else if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error_code: 'METHOD_NOT_ALLOWED' });
  }

  if (!authorized(req) && !(req.method === 'POST' && timingSafeEqualText(String(body.secret || readProvidedSecret(req) || ''), adminSecret()))) {
    return wantsJson(req)
      ? sendJson(res, 401, { error_code: 'ADMIN_UNAUTHORIZED' })
      : sendHtml(res, 401, loginPage());
  }

  try {
    const data = await snapshot();
    if (wantsJson(req) || req.method === 'HEAD') {
      if (req.method === 'HEAD') return res.status(200).end();
      return sendJson(res, 200, {
        private: true,
        counts: data.counts,
        funnel: funnel(data.counts),
        events: data.events
      });
    }
    return sendHtml(res, 200, dashboardPage(data));
  } catch (_) {
    return wantsJson(req)
      ? sendJson(res, 503, { error_code: 'RECEIPT_STORE_UNAVAILABLE' })
      : sendHtml(res, 503, loginPage('Monitor store is unavailable.'));
  }
};
