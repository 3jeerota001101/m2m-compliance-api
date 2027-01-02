const { getReceipt, getCandidateClearance, getGuardReceipt } = require('../lib/receipts');
const { APP_URL, ISSUER } = require('../lib/canonical');
const { record: recordMonitor } = require('../lib/monitor');

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function wantsHtml(req) {
  const accept = String(req.headers.accept || '');
  return accept.includes('text/html');
}

async function sendJson(req, res, status, payload) {
  res.setHeader('Cache-Control', 'private, no-store');
  await recordMonitor('verify', req, status);
  return res.status(status).json(payload);
}

async function sendHtml(req, res, status, html) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  await recordMonitor('verify', req, status);
  return res.status(status).send(html);
}

function page({ title, verified, rows, error }) {
  const items = (rows || []).map(([label, value]) => (
    `<div style="margin:12px 0;"><div style="color:#94a3b8;font-size:12px;letter-spacing:.04em;text-transform:uppercase;">${escapeHtml(label)}</div><div style="font-size:16px;word-break:break-all;">${escapeHtml(value)}</div></div>`
  )).join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="canonical" href="${APP_URL}/api/verify">
</head>
<body style="margin:0;font-family:Georgia,serif;background:#0b0f19;color:#f8fafc;">
  <main style="max-width:720px;margin:48px auto;padding:32px;border:1px solid #1e293b;background:#111827;">
    <p style="color:#38bdf8;letter-spacing:.12em;text-transform:uppercase;font-size:12px;">KorSigil Public Verification</p>
    <h1 style="margin:8px 0 16px;">${escapeHtml(title)}</h1>
    <p style="display:inline-block;padding:6px 10px;border:1px solid ${verified ? '#10b981' : '#f97316'};color:${verified ? '#10b981' : '#fdba74'};">${verified ? 'verified: true' : 'verified: false'}</p>
    ${error ? `<p>${escapeHtml(error)}</p>` : items}
    <p style="margin-top:28px;"><a href="${APP_URL}/" style="color:#38bdf8;">korsigil.com</a></p>
  </main>
</body>
</html>`;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const id = String(req.query.id || '').toUpperCase();
  const html = wantsHtml(req);

  if (/^KS-CAND-[A-F0-9]{12}$/.test(id)) {
    try {
      const record = await getCandidateClearance(id);
      if (!record) {
        const payload = { verified: false, clearance_token: id, error: 'No paid candidate clearance is stored for this id.', issuer: ISSUER };
        return html
          ? sendHtml(req, res, 404, page({ title: 'Candidate clearance not found', verified: false, error: payload.error }))
          : sendJson(req, res, 404, payload);
      }
      const payload = {
        verified: true,
        clearance_token: record.clearance_token,
        status: 'ACTIVE_CANDIDATE_CLEARANCE',
        sha256_attestation_hash: record.sha256,
        issued_at: record.issued_at,
        issuer: ISSUER
      };
      return html
        ? sendHtml(req, res, 200, page({
          title: 'KorSigil candidate clearance verified',
          verified: true,
          rows: [
            ['Clearance token', record.clearance_token],
            ['Issued at', record.issued_at],
            ['SHA-256 attestation hash', record.sha256],
            ['Status', 'ACTIVE_CANDIDATE_CLEARANCE']
          ]
        }))
        : sendJson(req, res, 200, payload);
    } catch (_) {
      return html
        ? sendHtml(req, res, 503, page({ title: 'Verification unavailable', verified: false, error: 'RECEIPT_STORE_UNAVAILABLE' }))
        : sendJson(req, res, 503, { verified: false, error_code: 'RECEIPT_STORE_UNAVAILABLE', issuer: ISSUER });
    }
  }

  if (/^KS-GUARD-[A-F0-9]{12}$/.test(id)) {
    try {
      const record = await getGuardReceipt(id);
      if (!record) {
        const payload = { verified: false, guard_receipt_id: id, error: 'No paid guard receipt is stored for this id.', issuer: ISSUER };
        return html
          ? sendHtml(req, res, 404, page({ title: 'Guard receipt not found', verified: false, error: payload.error }))
          : sendJson(req, res, 404, payload);
      }
      const payload = {
        verified: true,
        guard_receipt_id: record.guard_receipt_id,
        status: 'ACTIVE_GUARD_RECEIPT',
        sha256_attestation_hash: record.sha256,
        redactions_summary: record.redactions_summary,
        commitment_flag_count: record.commitment_flag_count,
        issued_at: record.issued_at,
        issuer: ISSUER
      };
      return html
        ? sendHtml(req, res, 200, page({
          title: 'KorSigil guard receipt verified',
          verified: true,
          rows: [
            ['Guard receipt', record.guard_receipt_id],
            ['Issued at', record.issued_at],
            ['SHA-256 attestation hash', record.sha256],
            ['Redactions', String((record.redactions_summary && record.redactions_summary.total) || 0)],
            ['Status', 'ACTIVE_GUARD_RECEIPT']
          ]
        }))
        : sendJson(req, res, 200, payload);
    } catch (_) {
      return html
        ? sendHtml(req, res, 503, page({ title: 'Verification unavailable', verified: false, error: 'RECEIPT_STORE_UNAVAILABLE' }))
        : sendJson(req, res, 503, { verified: false, error_code: 'RECEIPT_STORE_UNAVAILABLE', issuer: ISSUER });
    }
  }

  if (!/^KS-2027-[A-F0-9]{12}$/.test(id)) {
    const payload = {
      verified: false,
      error: 'Invalid or missing attestation ID. Expected KS-2027-, KS-CAND-, or KS-GUARD- plus 12 hex characters.',
      issuer: ISSUER,
      get_certified_endpoint: `${APP_URL}/api/audit`
    };
    return html
      ? sendHtml(req, res, 400, page({ title: 'Invalid attestation ID', verified: false, error: payload.error }))
      : sendJson(req, res, 400, payload);
  }

  try {
    const record = await getReceipt(id);
    if (!record) {
      const payload = {
        verified: false,
        attestation_receipt_id: id,
        error: 'No paid receipt is stored for this id.',
        issuer: ISSUER
      };
      return html
        ? sendHtml(req, res, 404, page({ title: 'Receipt not found', verified: false, error: payload.error }))
        : sendJson(req, res, 404, payload);
    }
    const payload = {
      verified: true,
      attestation_receipt_id: record.receipt_id,
      status: 'ACTIVE_2027_COMPLIANCE_WITNESS',
      sha256_attestation_hash: record.sha256,
      verification_seal_sha256: record.sha256,
      company: record.company,
      jurisdiction: record.state,
      ats_target: record.ats,
      headcount: record.headcount,
      amount_total_usd: 49,
      issued_at: record.issued_at,
      issuer: ISSUER
    };
    return html
      ? sendHtml(req, res, 200, page({
        title: `${record.company} is KorSigil verified`,
        verified: true,
        rows: [
          ['Company', record.company],
          ['Issued at', record.issued_at],
          ['SHA-256 attestation hash', record.sha256],
          ['Jurisdiction', record.state],
          ['ATS', record.ats],
          ['Status', 'ACTIVE_2027_COMPLIANCE_WITNESS'],
          ['Receipt', record.receipt_id]
        ]
      }))
      : sendJson(req, res, 200, payload);
  } catch (_) {
    return html
      ? sendHtml(req, res, 503, page({ title: 'Verification unavailable', verified: false, error: 'RECEIPT_STORE_UNAVAILABLE' }))
      : sendJson(req, res, 503, { verified: false, error_code: 'RECEIPT_STORE_UNAVAILABLE', issuer: ISSUER });
  }
};
