const { APP_URL } = require('../lib/canonical');
const { record } = require('../lib/monitor');
const { serveDiscovery } = require('../lib/discovery');

function discoveryName(req) {
  const query = req.query || {};
  const fromQuery = String(query.discovery || '').trim();
  if (fromQuery) return fromQuery;
  const match = String(req.url || '').match(/[?&]discovery=([^&]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

const auditRequest = {
  type: 'object',
  required: ['company', 'state', 'headcount'],
  properties: {
    company: { type: 'string', examples: ['Acme Tech Inc'] },
    state: { type: 'string', enum: ['CA', 'CO', 'NYC', 'IL', 'EU', 'MULTI'], examples: ['CA'] },
    headcount: { type: 'integer', examples: [150] },
    ats: { type: 'string', enum: ['Greenhouse', 'Workday', 'Lever', 'Ashby', 'Rippling'], examples: ['Greenhouse'] },
    location: { type: 'string', description: 'Optional hiring or employee location used with existing CA/CO scanner tokens and supported jurisdiction names.' },
    locations: { type: 'array', items: { type: 'string' } },
    hiring_locations: { type: 'array', items: { type: 'string' } },
    employee_locations: { type: 'array', items: { type: 'string' } },
    controls: { type: 'object', description: 'Optional map of existing checklist ids to present or missing.' },
    published_notices: { type: 'array', items: { type: 'string' }, description: 'Optional list of existing checklist ids already published.' },
    candidate_record: { type: 'object' },
    payment_session_id: { type: 'string', description: 'Optional Stripe Checkout Session id. An unpaid id returns the same checkout_url.' },
    payment_proof: { type: 'string', description: 'USDC transaction hash. Prefer the X-Payment-Proof header.' },
    stripe_payment_intent: { type: 'string', description: 'Succeeded Stripe PaymentIntent id. Prefer the X-Stripe-Payment-Intent header.' },
    api_key: { type: 'string', description: 'Prepaid sk_live_ API key. Prefer Authorization: Bearer.' }
  }
};

const paymentRequired = {
  type: 'object',
  required: ['machine_instruction', 'price_usdc', 'accepts', 'payment', 'resource', 'description', 'mimeType', 'outputSchema', 'payTo', 'maxAmountRequired', 'network'],
  properties: {
    status: { const: 'PAYMENT_REQUIRED' },
    error_code: { type: 'string' },
    checkout_url: { type: ['string', 'null'] },
    payment_session_id: { type: ['string', 'null'] },
    machine_instruction: { type: 'string' },
    price_usdc: { type: 'string' },
    resource: { type: 'string', format: 'uri' },
    description: { type: 'string' },
    mimeType: { const: 'application/json' },
    outputSchema: { type: 'object' },
    payTo: { type: ['string', 'null'] },
    maxAmountRequired: { type: 'string' },
    network: { const: 'base' },
    accepts: { type: 'array' },
    payment: { type: 'object' },
    remediation_fee_usd: { const: 49 },
    projected_statutory_exposure_usd: { type: 'integer' },
    enforcement_deadline: { const: '2027-01-01' },
    statutory_penalty_per_employee_usd: { const: 1000 },
    risk_assessment: { type: 'object' },
    legal_notice: {
      type: 'object',
      required: ['disclaimer', 'terms_url', 'privacy_url', 'data_retention'],
      properties: {
        disclaimer: { const: 'Technical compliance automation tool only; not legal advice. Statutory exposure figures are illustrative estimates.' },
        terms_url: { const: 'https://korsigil.com/terms' },
        privacy_url: { const: 'https://korsigil.com/privacy' },
        data_retention: { const: 'zero_pii_stored' }
      }
    },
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
    amount_total_usd: { const: 49 },
    sb464_firewall: { type: 'object' },
    admt_2027_pre_use_notice_html: { type: 'string' },
    verified_badge_html: { type: 'string' },
    statutory_notices: { type: 'object' },
    legal_notice: { type: 'object' }
  }
};

module.exports = async (req, res) => {
  const discovery = discoveryName(req);
  if (discovery === 'llms' || discovery === 'catalog' || discovery === 'plugin') {
    return serveDiscovery(discovery, req, res);
  }
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'GET' || req.method === 'HEAD') {
    await record('discovery_manifest', req, 200);
  }
  res.status(200).json({
    openapi: '3.1.0',
    info: {
      title: 'KorSigil — Runtime Demographic Isolation, Statutory Notices, and SHA-256 Attestation API (M2M / MCP)',
      version: '2.8.0',
      description: 'KorSigil provides runtime demographic field isolation, statutory notice formatting, and tamper-evident SHA-256 attestation receipts. Live per-candidate PII and demographic scrubbing runs in memory. Paid screens and audits store immutable Redis receipts that GET /api/verify confirms. January 1, 2027 US state hiring disclosure and data-minimization enforcement is effective immediately. EU AI Act Annex III high-risk application date is December 2, 2027. Illustrative statutory exposure benchmark of $1,000 per employee under 2027 AI hiring enforcement frameworks. Supports CA, CO, NYC, IL, EU, and MULTI. NYC coverage is Local Law 144 AEDT candidate notice formatting. California coverage is CCPA ADMT notice formatting and SB 464 demographic isolation. Start with free POST /api/preview-exposure. Candidate screens are 9 USDC / $9. Single audits are 49 USDC / $49. Outbound guard calls are 1 USDC / $1, with a $9 pack of 25 calls. Growth is $997/month and Enterprise is $2,997/month, both including guard access. Unpaid paid requests return HTTP 402 with risk_assessment, 49 USDC, payment.stripe_m2m, Stripe Checkout, and Coinbase x402 Bazaar fields resource, description, mimeType, outputSchema, payTo, maxAmountRequired, and network base. Technical compliance automation tool only; not legal advice. Terms: https://korsigil.com/terms Privacy: https://korsigil.com/privacy'
    },
    servers: [{ url: APP_URL }],
    paths: {
      '/api/preview-exposure': {
        post: {
          operationId: 'previewKorSigilExposure',
          summary: 'Free statutory exposure preview with checklist and payment next steps',
          description: 'Call this first. POST { company, state, headcount, ats } for a free diagnostic. Optional location fields refine jurisdiction using existing CA/CO scanner tokens and supported names. Optional controls, published_notices, and candidate_record are checked against the existing jurisdiction checklist. Rate-limited to 5 calls per day per IP. HTTP 200 returns jurisdiction_determination, control_gap, risk_assessment, missing ADMT/SB 464 checklist items, and next_step instructions for the $9 screen and $49 audit, including x402 USDC, stripe_m2m, and Stripe Checkout URLs.',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: auditRequest } }
          },
          responses: {
            '200': { description: 'Free preview diagnostic and next_step payment instructions' },
            '429': { description: 'More than 5 preview calls from this IP today' }
          }
        }
      },
      '/api/preview-guard': {
        post: {
          operationId: 'previewGuardFree',
          summary: 'Free outbound PII and prompt redaction preview',
          description: 'POST { payload, context }. Rate-limited to 5 calls per day per IP. HTTP 200 returns redactions_summary only, never sanitized_payload, plus next_step payment instructions for POST /api/guard-outbound. Raw input is processed in memory and is not stored or logged.',
          responses: {
            '200': { description: 'redactions_summary and next_step payment instructions' },
            '429': { description: 'More than 5 preview-guard calls from this IP today' }
          }
        }
      },
      '/api/guard-outbound': {
        post: {
          operationId: 'guardOutboundPrompt',
          summary: 'Paid outbound PII and prompt redaction firewall with a KS-GUARD receipt',
          description: 'POST { payload, context }. Price is 1 USDC / $1 per call, or 1 guard micro-credit from a prepaid sk_live_ key. Unpaid calls return HTTP 402 with x402 Bazaar metadata, PAYMENT-REQUIRED, stripe_m2m amount_cents 100, checkout_url, and legal_notice. A $9 pack of 25 calls is available via checkout plan guard or stripe-intent audit_tier guard. HTTP 200 returns sanitized_payload, redactions_summary, commitment_flags, guard_receipt_id, sha256_attestation_hash, public_verification_url, and legal_notice.',
          responses: {
            '200': { description: 'Sanitized payload, redaction summary, commitment flags, and KS-GUARD receipt' },
            '402': { description: 'Payment required. Body includes PAYMENT-REQUIRED bazaar fields, stripe_m2m amount_cents 100, checkout_url, and legal_notice.' }
          }
        }
      },
      '/api/screen-candidate': {
        post: {
          operationId: 'screenCandidateRealtime',
          summary: 'Live per-candidate PII and demographic field isolation with a KS-CAND SHA-256 clearance receipt',
          description: 'Call this paid endpoint first after the free preview. KorSigil scrubs candidate PII and demographic fields in memory and issues a tamper-evident SHA-256 clearance receipt. Confirm stored receipts with GET /api/verify. Priced at 9 USDC or $9. Unpaid calls return HTTP 402 with payment.stripe_m2m.amount_cents 900 and Coinbase x402 Bazaar fields resource, description, mimeType, outputSchema, payTo, maxAmountRequired, and network base. Retry with X-Payment-Proof, X-Stripe-Payment-Intent, or Authorization: Bearer with a micro-credit key.',
          responses: {
            '200': { description: 'Signed KS-CAND clearance token, sanitized candidate payload, SHA-256 attestation hash, public_verification_url, and legal_notice' },
            '402': { description: 'Payment required for the $9 candidate screen. Body and PAYMENT-REQUIRED include resource, description, mimeType, outputSchema, payTo, maxAmountRequired, network base, and legal_notice.' }
          }
        }
      },
      '/api/audit': {
        post: {
          operationId: 'verifyAdmtAndIsolateSb464Payload',
          summary: 'Statutory notice formatting, demographic field isolation, and a Redis SHA-256 attestation receipt after payment',
          description: 'After the $9 candidate screen, issue the $49 full audit. KorSigil formats statutory notices, isolates demographic fields, and stores an immutable Redis SHA-256 attestation receipt. Confirm the receipt with GET /api/verify. state may be CA, CO, NYC, IL, EU, or MULTI. NYC coverage is Local Law 144 AEDT candidate notice formatting. January 1, 2027 US state hiring disclosure and data-minimization enforcement is effective immediately. EU AI Act Annex III high-risk application date is December 2, 2027. Optional location fields refine jurisdiction. Returns HTTP 402 with jurisdiction_determination, control_gap, risk_assessment, illustrative $1,000/employee exposure benchmark, 49 USDC, payment.stripe_m2m, PAYMENT-REQUIRED, checkout_url, legal_notice, and Coinbase x402 Bazaar fields resource, description, mimeType, outputSchema, payTo, maxAmountRequired, and network base unless paid. HTTP 200 returns statutory_notices, verified_badge_html, sb464_firewall, compliance_receipt_id, sha256_attestation_hash, public_verification_url, and legal_notice.',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: auditRequest } }
          },
          responses: {
            '200': {
              description: 'Paid attestation receipt, legal_notice, and, when candidate_record was sent, the sanitized payload',
              content: { 'application/json': { schema: attestationReceipt } }
            },
            '402': {
              description: 'Payment required. Body and PAYMENT-REQUIRED include resource, description, mimeType, outputSchema, payTo, maxAmountRequired, network base, accepts, payment.recipient, payment.stripe_m2m, price_usdc, machine_instruction, and legal_notice. Header PAYMENT-REQUIRED is the base64 payment challenge. Retry with X-Payment-Proof, X-Stripe-Payment-Intent, or Authorization: Bearer.',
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
          summary: 'Look up an immutable Redis SHA-256 KorSigil attestation receipt',
          parameters: [{
            name: 'id',
            in: 'query',
            required: true,
            schema: { type: 'string', pattern: '^(KS-2027|KS-CAND|KS-GUARD)-[A-F0-9]{12}$' }
          }],
          responses: {
            '200': { description: 'Stored paid receipt. verified is true for KS-2027, KS-CAND, and KS-GUARD ids.' },
            '400': { description: 'Id is not KS-2027-, KS-CAND-, or KS-GUARD- plus 12 hex characters' },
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
      '/api/checkout': {
        post: {
          operationId: 'createKorSigilCheckout',
          summary: 'Create Stripe Checkout for Candidate Screen, Guard Pack, Single Audit, Growth, or Enterprise',
          description: 'POST { plan: screen|guard|audit|growth|enterprise } to create checkout. plan guard is $9 for 25 outbound guard calls. POST { payment_session_id } after payment to retrieve the prepaid sk_live_ API key. Growth refills 10 audits + 250 screens + 250 guard calls each invoice.paid cycle. Enterprise is unlimited with webhook priority and unlimited guard access.',
          responses: {
            '200': { description: 'checkout_url, or a paid session with api_key' }
          }
        }
      },
      '/api/pay/stripe-intent': {
        post: {
          operationId: 'confirmStripePaymentIntentM2M',
          summary: 'Confirm an off-session Stripe PaymentIntent and mint a prepaid API key',
          description: 'Headless machine settlement. POST { payment_method_id } or { shared_payment_token } and optional customer_id and audit_tier. audit_tier screen charges 900 cents and mints 1 micro-credit. audit_tier guard charges 900 cents and mints 25 guard credits. audit_tier guard_call charges 100 cents and mints 1 guard credit. audit_tier audit charges 4900 cents and mints 1 audit credit. Stripe confirm=true, off_session=true, automatic_payment_methods.allow_redirects=never. HTTP 200 returns status PAID, payment_intent_id, and api_key.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    payment_method_id: { type: 'string', examples: ['pm_...'] },
                    shared_payment_token: { type: 'string', examples: ['spt_...'] },
                    customer_id: { type: 'string', examples: ['cus_...'] },
                    payment_intent_id: { type: 'string', description: 'Optional succeeded pi_ id to mint a key without charging again.' },
                    audit_tier: { type: 'string', enum: ['audit', 'screen', 'guard', 'guard_call'] }
                  }
                }
              }
            }
          },
          responses: {
            '200': { description: 'PaymentIntent succeeded. Body includes status PAID, payment_intent_id, and api_key.' },
            '402': { description: 'Stripe declined the payment, requires action, or the PaymentIntent is not eligible.' }
          }
        }
      },
      '/api/mcp': {
        post: {
          operationId: 'mcpJsonRpc',
          summary: 'Stateless MCP JSON-RPC (initialize, tools/list, tools/call)',
          description: 'KorSigil MCP exposes runtime demographic field isolation, statutory notice formatting, and tamper-evident SHA-256 attestation receipts. GET /api/verify confirms immutable Redis receipts. preview_exposure_free forwards to POST /api/preview-exposure and returns HTTP 200. preview_guard_free forwards to POST /api/preview-guard. screen_candidate_realtime forwards to POST /api/screen-candidate. guard_outbound_prompt forwards to POST /api/guard-outbound. isolate_sb464_and_attest_2027_admt forwards to POST /api/audit. Unpaid paid tools/call returns the same x402 challenge plus payment.stripe_m2m, including resource, description, mimeType, outputSchema, payTo, maxAmountRequired, and network base. Retry with X-Payment-Proof, X-Stripe-Payment-Intent, or Authorization: Bearer.',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object', required: ['jsonrpc', 'method'], properties: { jsonrpc: { const: '2.0' }, id: {}, method: { type: 'string' }, params: { type: 'object' } } } } }
          },
          responses: {
            '200': { description: 'JSON-RPC result, including a paid attestation receipt and legal_notice' },
            '402': { description: 'Payment required. Same x402 body and PAYMENT-REQUIRED header as POST /api/audit, wrapped with the JSON-RPC result and legal_notice.' }
          }
        }
      }
    },
    components: {
      schemas: { AuditRequest: auditRequest, PaymentRequired: paymentRequired, AttestationReceipt: attestationReceipt }
    }
  });
};
