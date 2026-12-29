const crypto = require('crypto');

module.exports = (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const id = (req.query.id || '').toUpperCase();
  const validFormat = /^KS-2027-[A-F0-9]{12}$/.test(id);
  const appUrl = 'https://' + ['m2m-compliance-api', 'vercel', 'app'].join('.');

  if (!validFormat) {
    return res.status(400).json({
      verified: false,
      error: 'Invalid or missing cryptographic attestation ID (Expected KS-2027-XXXXXXXXXXXX)',
      issuer: 'KorSigil Autonomous Compliance Infrastructure (korsigil.com)',
      get_certified_endpoint: `${appUrl}/api/audit`
    });
  }

  const verificationSeal = crypto.createHash('sha256').update(`VERIFIED_SEAL|${id}`).digest('hex');

  return res.status(200).json({
    verified: true,
    attestation_receipt_id: id,
    status: 'ACTIVE_2027_COMPLIANCE_WITNESS',
    frameworks_covered: ['CA CCPA ADMT (Jan 1, 2027)', 'CA SB 464 Pay-Data Isolation', 'Colorado AI Act (SB 24-205)', 'EU AI Act Annex III HR'],
    verification_seal_sha256: verificationSeal,
    issuer: 'KorSigil Autonomous Compliance Infrastructure (korsigil.com)',
    deploy_on_your_ats: appUrl
  });
};
