const APP_URL = 'https://' + ['m2m-compliance-api', 'vercel', 'app'].join('.');

const INSTRUCTIONS = 'Stateless JSON MCP. No SSE and no Mcp-Session-Id. Tool isolate_sb464_and_attest_2027_admt calls POST /api/audit. A payment response includes checkout_url. Open it, pay $497 USD, then call the tool again with payment_session_id after Stripe payment_status is paid. An unpaid payment_session_id returns the same checkout_url.';

function toolList(id) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      tools: [
        {
          name: 'isolate_sb464_and_attest_2027_admt',
          description: 'KorSigil runtime compliance firewall for Jan 1, 2027 California ADMT, SB 464 demographic data isolation ($1,000/employee penalty), Colorado AI Act, and EU AI Act Annex III. Strips protected fields from candidate JSON, including nested objects, and issues a SHA-256 attestation receipt after a paid $497 Stripe Checkout.',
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
  };
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method === 'GET') return res.status(200).json(toolList(1));
  if (req.method !== 'POST') {
    return res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
  }

  const body = req.body || {};
  const id = Object.prototype.hasOwnProperty.call(body, 'id') ? body.id : null;
  if (!body.method || typeof body.method !== 'string') {
    return res.status(200).json({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } });
  }

  if (body.method === 'initialize') {
    return res.status(200).json({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'korsigil-2027-compliance-mcp', version: '2.1.0' },
        instructions: INSTRUCTIONS
      }
    });
  }

  if (body.method === 'tools/list') return res.status(200).json(toolList(id));

  if (body.method === 'tools/call') {
    const args = body.params?.arguments || {};
    try {
      const auditRes = await fetch(`${APP_URL}/api/audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args)
      });
      const payload = await auditRes.json();
      const summary = payload.machine_instruction
        || (payload.compliance_receipt_id
          ? `Receipt ${payload.compliance_receipt_id} ${payload.public_verification_url}`
          : (payload.error_code || 'Audit failed'));
      const isError = auditRes.status !== 200 && auditRes.status !== 402;
      return res.status(200).json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            { type: 'text', text: summary },
            { type: 'text', text: JSON.stringify(payload) }
          ],
          isError
        }
      });
    } catch (_) {
      return res.status(200).json({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: 'Audit request failed' }],
          isError: true
        }
      });
    }
  }

  return res.status(200).json({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: 'Method not found' }
  });
};
