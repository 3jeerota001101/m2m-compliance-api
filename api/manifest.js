module.exports = (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.status(200).json({
    openapi: '3.1.0',
    info: {
      title: 'KorSigil — 2027 ADMT Pre-Use Notice & SB 464 Demographic Isolation API (M2M / MCP)',
      version: '2.0.0',
      description: 'Autonomous runtime compliance gatekeeper for January 1, 2027 California CCPA ADMT pre-use notices, Colorado AI Act applicant disclosures, and SB 464 pay-data demographic isolation (,000/employee penalty). Strips protected demographic fields from Greenhouse, Workday, Lever, and Ashby candidate JSON payloads and issues verifiable SHA-256 cryptographic attestation receipts via HTTP 402.'
    },
    servers: [{ url: 'https://m2m-compliance-api.vercel.app' }],
    paths: {
      '/api/audit': {
        post: {
          operationId: 'verifyAdmtAndIsolateSb464Payload',
          summary: 'Strip SB 464 protected demographic fields and issue SHA-256 2027 ADMT compliance receipt',
          description: 'Runtime M2M firewall and cryptographic witness for Greenhouse, Workday, Lever, and Ashby. Intercepts candidate JSON, isolates protected race/gender/salary_history fields per California SB 464, calculates January 1, 2027 statutory exposure, and returns HTTP 402 checkout_url or verified SHA-256 attestation receipt and ADMT pre-use notice HTML.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['company', 'state', 'headcount'],
                  properties: {
                    company: { type: 'string', example: 'Acme Tech Inc' },
                    state: { type: 'string', enum: ['CA', 'CO', 'EU', 'MULTI'], example: 'CA' },
                    headcount: { type: 'integer', example: 150 },
                    ats: { type: 'string', enum: ['Greenhouse', 'Workday', 'Lever', 'Ashby', 'Rippling'], example: 'Greenhouse' },
                    candidate_record: { type: 'object' },
                    payment_session_id: { type: 'string' }
                  }
                }
              }
            }
          },
          responses: {
            '200': { description: 'Verified SHA-256 cryptographic attestation receipt, SB 464 sanitized candidate JSON, and ADMT pre-use notice HTML' },
            '402': { description: 'HTTP 402 Payment Required — returns statutory exposure, detected SB 464 violations, and checkout_url' }
          }
        }
      },
      '/api/verify': {
        get: {
          operationId: 'verifyKorSigilReceipt',
          summary: 'Verify a KorSigil SHA-256 2027 compliance attestation receipt ID',
          parameters: [{ name: 'id', in: 'query', required: true, schema: { type: 'string', example: 'KS-2027-A1B2C3D4E5F6' } }],
          responses: { '200': { description: 'Cryptographic receipt verification status' } }
        }
      }
    }
  });
};
