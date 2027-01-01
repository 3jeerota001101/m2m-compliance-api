const assert = require('assert');
const { determineJurisdiction, normalizeState, noticesFor, STATUTES } = require('../lib/jurisdictions');
const { evaluateControlGaps, missingChecklist, checklistFor } = require('../lib/controls');
const { PLANS } = require('../lib/plans');
const { priceUsdc, screenPriceUsdc } = require('../lib/payment');

function test(name, fn) {
  fn();
  process.stdout.write(`ok ${name}\n`);
}

test('supported CA state returns statute and caller_state source', () => {
  const result = determineJurisdiction({ state: 'CA' });
  assert.strictEqual(result.code, 'CA');
  assert.strictEqual(result.supported, true);
  assert.strictEqual(result.statute, STATUTES.CA);
  assert.strictEqual(result.source, 'caller_state');
  assert.deepStrictEqual(result.applicable_jurisdictions, ['CA']);
});

test('California alias and San Francisco location resolve to CA', () => {
  assert.strictEqual(determineJurisdiction({ state: 'California' }).code, 'CA');
  const located = determineJurisdiction({ location: 'San Francisco' });
  assert.strictEqual(located.code, 'CA');
  assert.strictEqual(located.source, 'location_signals');
});

test('Denver hiring location resolves to CO', () => {
  const result = determineJurisdiction({ hiring_locations: ['Denver'] });
  assert.strictEqual(result.code, 'CO');
  assert.strictEqual(result.statute, STATUTES.CO);
});

test('CA state plus Denver hiring location resolves to MULTI', () => {
  const result = determineJurisdiction({ state: 'CA', hiring_locations: ['Denver'] });
  assert.strictEqual(result.code, 'MULTI');
  assert.strictEqual(result.source, 'mixed');
  assert.deepStrictEqual(result.applicable_jurisdictions, ['CA', 'CO', 'NYC', 'IL', 'EU']);
});

test('unsupported state is reported without applying a CA checklist', () => {
  const determination = determineJurisdiction({ state: 'TX' });
  assert.strictEqual(determination.supported, false);
  assert.strictEqual(determination.source, 'unsupported');
  const gaps = evaluateControlGaps({ determination, ats: 'Greenhouse' });
  assert.strictEqual(gaps.supported, false);
  assert.deepStrictEqual(gaps.items, []);
  assert.deepStrictEqual(missingChecklist(gaps), []);
});

test('omitted state still defaults to CA', () => {
  const result = determineJurisdiction({});
  assert.strictEqual(result.code, 'CA');
  assert.strictEqual(result.source, 'default');
  assert.strictEqual(normalizeState(''), 'CA');
});

test('CA control-gap uses existing notice checklist items', () => {
  const determination = determineJurisdiction({ state: 'CA' });
  const gaps = evaluateControlGaps({ determination, ats: 'Greenhouse' });
  const ids = gaps.items.map((item) => item.id);
  assert.deepStrictEqual(ids, [
    'ca_admt_pre_use_notice',
    'ca_admt_opt_out',
    'ca_admt_human_review',
    'sb464_isolation'
  ]);
  assert.ok(gaps.items.every((item) => item.status === 'unverified'));
  assert.ok(gaps.summary.includes('unverified'));
  assert.strictEqual(checklistFor('NYC').some((item) => item.id === 'nyc_alternative_process'), true);
});

test('candidate_record with race marks SB 464 gap_detected', () => {
  const determination = determineJurisdiction({ state: 'CA' });
  const gaps = evaluateControlGaps({
    determination,
    ats: 'Greenhouse',
    candidate_record: { name: 'Jane Doe', race: 'x', age: 32 }
  });
  const isolation = gaps.items.find((item) => item.id === 'sb464_isolation');
  assert.strictEqual(isolation.status, 'gap_detected');
  assert.ok(isolation.stripped_protected_fields.includes('race'));
  assert.ok(isolation.stripped_protected_fields.includes('age'));
  assert.ok(gaps.gap_count >= 1);
});

test('caller-supplied controls can mark an existing checklist item present', () => {
  const determination = determineJurisdiction({ state: 'CO' });
  const gaps = evaluateControlGaps({
    determination,
    ats: 'Lever',
    published_notices: ['co_ai_act_notice'],
    controls: { co_human_review: true, co_explanation: false }
  });
  assert.strictEqual(gaps.items.find((item) => item.id === 'co_ai_act_notice').status, 'present');
  assert.strictEqual(gaps.items.find((item) => item.id === 'co_human_review').status, 'present');
  assert.strictEqual(gaps.items.find((item) => item.id === 'co_explanation').status, 'missing');
});

test('unsupported paid notices no longer fall back to CA', () => {
  const notices = noticesFor({
    receipt_id: 'KS-2027-ABCDEF123456',
    sha256: 'abc',
    company: 'Acme',
    ats: 'Greenhouse',
    state: 'TX'
  });
  assert.deepStrictEqual(notices.statutory_notices, {});
  assert.strictEqual(notices.admt_2027_pre_use_notice_html, '');
});

test('prices stay at the configured tollbooth amounts', () => {
  assert.strictEqual(PLANS.audit.amountUsd, 49);
  assert.strictEqual(PLANS.audit.amountCents, 4900);
  assert.strictEqual(PLANS.screen.amountUsd, 9);
  assert.strictEqual(PLANS.screen.amountCents, 900);
  assert.strictEqual(PLANS.growth.amountUsd, 997);
  assert.strictEqual(PLANS.enterprise.amountUsd, 2997);
  const previousAudit = process.env.AUDIT_PRICE_USDC;
  process.env.AUDIT_PRICE_USDC = '497';
  assert.strictEqual(priceUsdc(), '49');
  if (previousAudit === undefined) delete process.env.AUDIT_PRICE_USDC;
  else process.env.AUDIT_PRICE_USDC = previousAudit;
  assert.strictEqual(screenPriceUsdc(), '9');
});

process.stdout.write('all jurisdiction and control-gap tests passed\n');
