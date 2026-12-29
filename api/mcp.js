const APP_URL = 'https://' + ['m2m-compliance-api', 'vercel', 'app'].join('.');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const body = req.body || {};
  const method = body.method || 'tools/list';
  const id = body.id ?? 1;

  if (method === 'initialize') {
    return res.status(200).json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'korsigil-2027-compliance-mcp', version: '2.0.0' }
      }
    });
  }

  if (method === 'tools/list') {
    return res.status(200).json({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'isolate_sb464_and_attest_2027_admt',
            description: 'KorSigil runtime compliance firewall and cryptographic witness for Jan 1, 2027 California ADMT, SB 464 demographic data isolation ($1,000/employee penalty), Colorado AI Act, and EU AI Act Annex III. Strips protected fields from candidate JSON and issues a verifiable SHA-256 attestation receipt via HTTP 402.',
            inputSchema: {
              type: 'object',
              required: ['company', 'state', 'headcount'],
              properties: {
                company: { type: 'string' },
                state: { type: 'string', enum: ['CA', 'CO', 'EU', 'MULTI'] },
                headcount: { type: 'integer' },
                ats: { type: 'string' },
                candidate_record: { type: 'object' },
                payment_session_id: { type: 'string' }
              }
            }
          }
        ]
      }
    });
  }

  if (method === 'tools/call') {
    const args = body.params?.arguments || {};
    const auditRes = await fetch(`${APP_URL}/api/audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args)
    });
    const payload = await auditRes.json();
    return res.status(200).json({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        isError: auditRes.status === 402
      }
    });
  }

  return res.status(200).json({ jsonrpc: '2.0', id, result: {} });
};
