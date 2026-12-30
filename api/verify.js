const { getReceipt } = require('../lib/receipts');
const { APP_URL, ISSUER } = require('../lib/canonical');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  const id = String(req.query.id || '').toUpperCase();
  if (!/^KS-2027-[A-F0-9]{12}$/.test(id)) {
    return res.status(400).json({
      verified: false,
      error: 'Invalid or missing attestation ID. Expected KS-2027- plus 12 hex characters.',
      issuer: ISSUER,
      get_certified_endpoint: `${APP_URL}/api/audit`
    });
  }

  try {
    const record = await getReceipt(id);
    if (!record) {
      return res.status(404).json({
        verified: false,
        attestation_receipt_id: id,
        error: 'No paid receipt is stored for this id.',
        issuer: ISSUER
      });
    }
    return res.status(200).json({
      verified: true,
      attestation_receipt_id: record.receipt_id,
      status: 'ACTIVE_2027_COMPLIANCE_WITNESS',
      sha256_attestation_hash: record.sha256,
      verification_seal_sha256: record.sha256,
      company: record.company,
      jurisdiction: record.state,
      ats_target: record.ats,
      headcount: record.headcount,
      amount_total_usd: 497,
      issued_at: record.issued_at,
      issuer: ISSUER
    });
  } catch (_) {
    return res.status(503).json({
      verified: false,
      error_code: 'RECEIPT_STORE_UNAVAILABLE',
      issuer: ISSUER
    });
  }
};
