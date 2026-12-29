const APP_URL = 'https://m2m-compliance-api.vercel.app';

const auditRequest = {
  type: 'object',
  required: ['company', 'state', 'headcount'],
  properties: {
    company: { type: 'string', examples: ['Acme Tech Inc'] },
    state: { type: 'string', enum: ['CA', 'CO', 'EU', 'MULTI'], examples: ['CA'] },
    headcount: { type: 'integer', examples: [150] },
    ats: { type: 'string', enum: ['Greenhouse', 'Workday', 'Lever', 'Ashby', 'Rippling'], examples: ['Greenhouse'] },
    candidate_record: { type: 'object' },
    payment_session_id: { type: 'string', description: 'Stripe Checkout Session id returned by the 402 response. Send it again only after payment_status is paid. An unpaid id returns the same checkout_url.' }
  }
};

const paymentRequired = {
  type: 'object',
  required: ['checkout_url', 'payment_session_id', 'machine_instruction', 'remediation_fee_usd'],
  properties: {
    status: { const: 'PAYMENT_REQUIRED' },
    error_code: { const: 'HTTP_402_COMPLIANCE_GATE' },
    checkout_url: { type: 'string', format: 'uri' },
    payment_session_id: { type: 'string' },
    machine_instruction: { type: 'string' },
    remediation_fee_usd: { const: 497 },
    projected_statutory_exposure_usd: { type: 'integer' },
    sb464_preview_detected_protected_fields: { type: 'array', items: { type: 'string' } },
    company: { type: 'string' },
    jurisdiction: { type: 'string' },
    ats_target: { type: 'string' },
    issuer: { type: 'string' }
  }
};

const attestationReceipt = {
  type: 'object',
  required: ['compliance_receipt_id', 'sha256_attestation_hash', 'public_verification_url'],
  properties: {
    status: { const: 'COMPLIANT_VERIFIED' },
    compliance_receipt_id: { type: 'string', pattern: '^KS-2027-[A-F0-9]{12}$' },
    sha256_attestation_hash: { type: 'string' },
    public_verification_url: { type: 'string', format: 'uri' },
    company: { type: 'string' },
    jurisdiction: { type: 'string' },
    ats_target: { type: 'string' },
    amount_total_usd: { const: 497 },
    sb464_firewall: { type: 'object' },
    admt_2027_pre_use_notice_html: { type: 'string' }
  }
};

module.exports = (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.status(200).json({
    openapi: '3.1.0',
    info: {
      title: 'KorSigil — 2027 ADMT Pre-Use Notice & SB 464 Demographic Isolation API (M2M / MCP)',
      version: '2.1.0',
      description: 'Autonomous runtime compliance gatekeeper for January 1, 2027 California CCPA ADMT pre-use notices, Colorado AI Act applicant disclosures, and SB 464 pay-data demographic isolation ($1,000/employee penalty). Strips protected demographic fields from Greenhouse, Workday, Lever, and Ashby candidate JSON payloads and issues a SHA-256 attestation receipt after a paid $497 Stripe Checkout.'
    },
    servers: [{ url: APP_URL }],
    paths: {
      '/api/audit': {
        post: {
          operationId: 'verifyAdmtAndIsolateSb464Payload',
          summary: 'Strip SB 464 protected fields and issue a SHA-256 2027 ADMT receipt after payment',
          description: 'Returns HTTP 402 with checkout_url until Stripe payment_status is paid for a $497 korsigil-2027-admt Checkout Session. Re-POST the same payment_session_id after payment. An unpaid id returns the same checkout_url.',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: auditRequest } }
          },
          responses: {
            '200': {
              description: 'Paid attestation receipt and, when candidate_record was sent, the sanitized payload',
              content: { 'application/json': { schema: attestationReceipt } }
            },
            '402': {
              description: 'Payment required. Body includes checkout_url, payment_session_id, and machine_instruction. Response header Link rel=payment points at checkout_url.',
              content: { 'application/json': { schema: paymentRequired } }
            },
            '409': {
              description: 'payment_session_id is missing in Stripe, expired, or not a paid $497 korsigil-2027-admt session',
              content: { 'application/json': { schema: { type: 'object', properties: { error_code: { const: 'PAYMENT_NOT_ELIGIBLE' } } } } }
            },
            '503': {
              description: 'Stripe checkout or the receipt store is unavailable',
              content: { 'application/json': { schema: { type: 'object', properties: { error_code: { type: 'string' } } } } }
            }
          }
        }
      },
      '/api/verify': {
        get: {
          operationId: 'verifyKorSigilReceipt',
          summary: 'Look up a paid KorSigil attestation receipt',
          parameters: [{
            name: 'id',
            in: 'query',
            required: true,
            schema: { type: 'string', pattern: '^KS-2027-[A-F0-9]{12}$' }
          }],
          responses: {
            '200': { description: 'Stored paid receipt. verified is true.' },
            '400': { description: 'Id is not KS-2027- plus 12 hex characters' },
            '404': { description: 'Id is well formed and no paid receipt is stored' },
            '503': { description: 'Receipt store is unavailable' }
          }
        }
      },
      '/api/mcp': {
        post: {
          operationId: 'mcpJsonRpc',
          summary: 'Stateless MCP JSON-RPC (initialize, tools/list, tools/call)',
          description: 'No SSE stream and no Mcp-Session-Id. tools/call forwards to POST /api/audit. HTTP 402 is returned to the agent as isError false, with machine_instruction in the first text content item.',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', required: ['jsonrpc', 'method'], properties: { jsonrpc: { const: '2.0' }, id: {}, method: { type: 'string' }, params: { type: 'object' } } } } }
          },
          responses: {
            '200': { description: 'JSON-RPC result or error' }
          }
        }
      }
    },
    components: {
      schemas: { AuditRequest: auditRequest, PaymentRequired: paymentRequired, AttestationReceipt: attestationReceipt }
    }
  });
};
