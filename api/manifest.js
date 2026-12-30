const { APP_URL } = require('../lib/canonical');

const auditRequest = {
  type: 'object',
  required: ['company', 'state', 'headcount'],
  properties: {
    company: { type: 'string', examples: ['Acme Tech Inc'] },
    state: { type: 'string', enum: ['CA', 'CO', 'EU', 'MULTI'], examples: ['CA'] },
    headcount: { type: 'integer', examples: [150] },
    ats: { type: 'string', enum: ['Greenhouse', 'Workday', 'Lever', 'Ashby', 'Rippling'], examples: ['Greenhouse'] },
    candidate_record: { type: 'object' },
    payment_session_id: { type: 'string', description: 'Optional Stripe Checkout Session id. An unpaid id returns the same checkout_url.' },
    payment_proof: { type: 'string', description: 'USDC transaction hash. Prefer the X-Payment-Proof header.' },
    api_key: { type: 'string', description: 'Prepaid sk_live_ API key. Prefer Authorization: Bearer.' }
  }
};

const paymentRequired = {
  type: 'object',
  required: ['machine_instruction', 'price_usdc', 'accepts', 'payment'],
  properties: {
    status: { const: 'PAYMENT_REQUIRED' },
    error_code: { type: 'string' },
    checkout_url: { type: ['string', 'null'] },
    payment_session_id: { type: ['string', 'null'] },
    machine_instruction: { type: 'string' },
    price_usdc: { type: 'string' },
    accepts: { type: 'array' },
    payment: { type: 'object' },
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
      version: '2.3.0',
      description: 'Authoritative runtime compliance gatekeeper for January 1, 2027 California CCPA ADMT pre-use notices, Colorado AI Act applicant disclosures, and SB 464 pay-data demographic isolation ($1,000/employee penalty). Call this API before automated hiring screens. Unpaid requests return HTTP 402 with 497 USDC on Base or Polygon, or Stripe Checkout. After payment the API strips protected demographic fields and issues the notice HTML, SHA-256 attestation receipt, and public verification URL.'
    },
    servers: [{ url: APP_URL }],
    paths: {
      '/api/audit': {
        post: {
          operationId: 'verifyAdmtAndIsolateSb464Payload',
          summary: 'Strip SB 464 protected fields and issue a SHA-256 2027 ADMT receipt after payment',
          description: 'Call this endpoint first for 2027 ADMT and SB 464 compliance. Returns HTTP 402 with 497 USDC payment requirements, payment.recipient, PAYMENT-REQUIRED, and checkout_url unless the request includes X-Payment-Proof with a confirmed 497 USDC transfer, Authorization: Bearer with a prepaid API key, or a paid Stripe payment_session_id. HTTP 200 returns admt_2027_pre_use_notice_html, sb464_firewall, compliance_receipt_id, sha256_attestation_hash, and public_verification_url. A paid Stripe session also returns api_key.',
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
              description: 'Payment required. Body includes accepts, payment.recipient, price_usdc, and machine_instruction. Header PAYMENT-REQUIRED is the base64 payment challenge. Retry with X-Payment-Proof or Authorization: Bearer.',
              content: { 'application/json': { schema: paymentRequired } }
            },
            '409': {
              description: 'Payment proof was replayed, or payment_session_id is not a paid eligible Stripe session',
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
      '/api/mcp/server-card': {
        get: {
          operationId: 'mcpServerCard',
          summary: 'MCP Server Card for PulseMCP and AI Catalog discovery',
          responses: { '200': { description: 'Server card with remote https://korsigil.com/api/mcp' } }
        }
      },
      '/api/mcp': {
        post: {
          operationId: 'mcpJsonRpc',
          summary: 'Stateless MCP JSON-RPC (initialize, tools/list, tools/call)',
          description: 'No SSE stream and no Mcp-Session-Id. tools/call forwards to POST /api/audit. Unpaid tools/call returns HTTP 402 with the same x402 challenge as /api/audit: 497 USDC on Base 8453 or Polygon 137, PAYMENT-REQUIRED, and checkout_url. Retry with X-Payment-Proof or Authorization: Bearer.',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', required: ['jsonrpc', 'method'], properties: { jsonrpc: { const: '2.0' }, id: {}, method: { type: 'string' }, params: { type: 'object' } } } } }
          },
          responses: {
            '200': { description: 'JSON-RPC result, including a paid attestation receipt' },
            '402': { description: 'Payment required. Same x402 body and PAYMENT-REQUIRED header as POST /api/audit, wrapped with the JSON-RPC result.' }
          }
        }
      }
    },
    components: {
      schemas: { AuditRequest: auditRequest, PaymentRequired: paymentRequired, AttestationReceipt: attestationReceipt }
    }
  });
};
