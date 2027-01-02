const assert = require('assert');
const { guardPayload, luhnValid } = require('../lib/guard');
const { buildGuardReceipt } = require('../lib/receipts');
const { PLANS, resolvePlan } = require('../lib/plans');
const { guardPriceUsdc, bazaarChallenge } = require('../lib/payment');
const { resolveTier, paymentIntentMatchesTier, stripeM2mChallenge } = require('../lib/stripe');
const { isPreviewGuardRequest, isGuardOutboundRequest } = require('../lib/guard-http');
const fs = require('fs');
const path = require('path');

function test(name, fn) {
  fn();
  process.stdout.write(`ok ${name}\n`);
}

test('redacts API keys, SSNs, Luhn cards, emails, and phones', () => {
  const result = guardPayload(
    'Key ' + ['sk', 'live', 'a'.repeat(64)].join('_') + ' SSN 123-45-6789 card 4111 1111 1111 1111 email jane.doe@example.com phone 415-555-2671',
    {}
  );
  assert.strictEqual(result.sanitized_payload.includes('sk_live_'), false);
  assert.ok(result.sanitized_payload.includes('[REDACTED_API_KEY]'));
  assert.ok(result.sanitized_payload.includes('[REDACTED_SSN]'));
  assert.ok(result.sanitized_payload.includes('[REDACTED_CARD]'));
  assert.ok(result.sanitized_payload.includes('[REDACTED_EMAIL]'));
  assert.ok(result.sanitized_payload.includes('[REDACTED_PHONE]'));
  assert.ok(result.redactions_summary.api_keys >= 1);
  assert.strictEqual(result.redactions_summary.ssns, 1);
  assert.strictEqual(result.redactions_summary.cards, 1);
  assert.strictEqual(result.redactions_summary.emails, 1);
  assert.strictEqual(result.redactions_summary.phones, 1);
  assert.strictEqual(JSON.stringify(result.redactions_summary).includes('jane.doe'), false);
  assert.strictEqual(JSON.stringify(result.redactions_summary).includes('4111'), false);
});

test('leaves non-Luhn digit strings and safe prose unchanged', () => {
  assert.strictEqual(luhnValid('4111111111111111'), true);
  assert.strictEqual(luhnValid('4111111111111112'), false);
  const result = guardPayload('Order 4111111111111112 is ready for pickup tomorrow.', {});
  assert.ok(result.sanitized_payload.includes('4111111111111112'));
  assert.strictEqual(result.redactions_summary.cards, 0);
  assert.strictEqual(result.sanitized_payload.includes('ready for pickup tomorrow'), true);
});

test('walks objects and arrays without storing raw secrets in the summary', () => {
  const result = guardPayload({
    message: 'Reach me at alex@examplecorp.com',
    nested: ['Call 212-555-0199']
  }, {});
  assert.strictEqual(result.sanitized_payload.message, 'Reach me at [REDACTED_EMAIL]');
  assert.strictEqual(result.sanitized_payload.nested[0], 'Call [REDACTED_PHONE]');
  assert.strictEqual(result.redactions_summary.emails, 1);
  assert.strictEqual(result.redactions_summary.phones, 1);
});

test('flags unauthorized commitments only when block_commitments is true', () => {
  const text = 'We guarantee a full refund and we waive all claims. The office opens at 9.';
  const open = guardPayload(text, { block_commitments: false });
  assert.deepStrictEqual(open.commitment_flags, []);
  assert.strictEqual(open.sanitized_payload, text);
  const blocked = guardPayload(text, { block_commitments: true });
  assert.ok(blocked.commitment_flags.length >= 2);
  assert.ok(blocked.commitment_flags.every((flag) => flag.action === 'flag_only'));
  assert.strictEqual(blocked.sanitized_payload, text);
});

test('guard receipts stay non-PII and use KS-GUARD ids', () => {
  const receipt = buildGuardReceipt({
    paymentId: 'tx:abc',
    redactionsSummary: { api_keys: 1, ssns: 0, cards: 0, emails: 1, phones: 0, total: 2 },
    commitmentFlagCount: 1
  });
  assert.match(receipt.guard_receipt_id, /^KS-GUARD-[A-F0-9]{12}$/);
  assert.strictEqual(receipt.redactions_summary.total, 2);
  const blob = JSON.stringify(receipt);
  assert.strictEqual(blob.includes('payload'), false);
  assert.strictEqual(blob.includes('@'), false);
});

test('guard pricing, pack, and stripe tiers stay at the architect amounts', () => {
  assert.strictEqual(guardPriceUsdc(), '1');
  assert.strictEqual(PLANS.guard.amountUsd, 9);
  assert.strictEqual(PLANS.guard.guards, 25);
  assert.strictEqual(PLANS.growth.guards, 250);
  assert.strictEqual(PLANS.enterprise.unlimitedGuards, true);
  assert.strictEqual(resolvePlan('guard').id, 'guard');
  assert.strictEqual(resolveTier('guard').amountCents, 900);
  assert.strictEqual(resolveTier('guard').guards, 25);
  assert.strictEqual(resolveTier('guard_call').amountCents, 100);
  assert.strictEqual(stripeM2mChallenge('guard_call').amount_cents, 100);
  assert.strictEqual(stripeM2mChallenge('guard').amount_cents, 900);
});

test('guard PaymentIntents do not unlock candidate screens', () => {
  const screenIntent = {
    status: 'succeeded',
    currency: 'usd',
    amount: 900,
    metadata: { audit_tier: 'screen', product: 'korsigil-screen-candidate' }
  };
  const packIntent = {
    status: 'succeeded',
    currency: 'usd',
    amount: 900,
    metadata: { audit_tier: 'guard', product: 'korsigil-guard-pack' }
  };
  const callIntent = {
    status: 'succeeded',
    currency: 'usd',
    amount: 100,
    metadata: { audit_tier: 'guard_call', product: 'korsigil-guard-call' }
  };
  assert.strictEqual(paymentIntentMatchesTier(screenIntent, 'screen'), true);
  assert.strictEqual(paymentIntentMatchesTier(packIntent, 'screen'), false);
  assert.strictEqual(paymentIntentMatchesTier(packIntent, 'guard'), true);
  assert.strictEqual(paymentIntentMatchesTier(callIntent, 'guard_call'), true);
  assert.strictEqual(paymentIntentMatchesTier(callIntent, 'screen'), false);
});

test('x402 bazaar challenge advertises the $1 guard route', () => {
  const previousWallet = process.env.RECEIVING_WALLET_ADDRESS;
  process.env.RECEIVING_WALLET_ADDRESS = '0x4aBD83fd958F1f81c29bd35052d868Ff6fe2A5F5';
  const challenge = bazaarChallenge('1', 'guard');
  const decoded = JSON.parse(Buffer.from(challenge.headerValue, 'base64').toString('utf8'));
  assert.strictEqual(decoded.resource, 'https://korsigil.com/api/guard-outbound');
  assert.strictEqual(decoded.network, 'base');
  assert.strictEqual(decoded.maxAmountRequired, '1000000');
  assert.ok(decoded.outputSchema.input.method === 'POST');
  if (previousWallet === undefined) delete process.env.RECEIVING_WALLET_ADDRESS;
  else process.env.RECEIVING_WALLET_ADDRESS = previousWallet;
});

test('folded rewrite queries select the guard handlers', () => {
  assert.strictEqual(isPreviewGuardRequest({ query: { guard: 'preview' }, url: '/api/preview-exposure?guard=preview' }), true);
  assert.strictEqual(isGuardOutboundRequest({ query: { guard: 'outbound' }, url: '/api/screen-candidate?guard=outbound' }), true);
  assert.strictEqual(isPreviewGuardRequest({ query: {}, url: '/api/preview-exposure' }), false);
});

test('parking lot keeps engines 3 and 4 locked and marks engine 2 deployed', () => {
  const parking = fs.readFileSync(path.join(__dirname, '..', 'PARKING_LOT.md'), 'utf8');
  assert.match(parking, /Engine #2 — ACTIVE \/ DEPLOYED/);
  assert.match(parking, /Engine #3 — locked/);
  assert.match(parking, /Engine #4 — locked/);
  assert.match(parking, /Status: locked\. Leave locked\. Do not implement this endpoint\./);
  assert.doesNotMatch(parking, /Engine #3 — ACTIVE/);
  assert.doesNotMatch(parking, /Engine #4 — ACTIVE/);
});

test('api folder stays within the 12-function deploy cap', () => {
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js') && !entry.name.startsWith('_') && !entry.name.startsWith('.')) files.push(full);
    }
  }
  walk(path.join(__dirname, '..', 'api'));
  assert.ok(files.length <= 12, `expected at most 12 API functions, found ${files.length}`);
});

process.stdout.write('all guard tests passed\n');
