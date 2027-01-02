const assert = require('assert');
const { buildEvent, assertSafeEvent, funnel, KINDS, parseCount, tallyEvents } = require('../lib/monitor');
const { cookieToken, timingSafeEqualText } = require('../lib/admin-auth');
const { readDiscovery } = require('../lib/discovery');
const { PLANS } = require('../lib/plans');
const fs = require('fs');
const path = require('path');

function test(name, fn) {
  fn();
  process.stdout.write(`ok ${name}\n`);
}

test('records only operational event fields', () => {
  const event = buildEvent('discovery_llms', {
    method: 'GET',
    url: '/llms.txt?secret=nope',
    headers: { 'user-agent': 'TestAgent/1.0' }
  }, 200);
  assert.deepStrictEqual(Object.keys(event).sort(), ['kind', 'method', 'path', 'status', 'ts', 'ua']);
  assert.strictEqual(event.path, '/llms.txt');
  assert.strictEqual(event.kind, 'discovery_llms');
  assert.strictEqual(event.ua, 'TestAgent/1.0');
});

test('blocks applicant and payment fields from monitor events', () => {
  assert.throws(() => assertSafeEvent({ kind: 'preview', candidate_record: { race: 'x' } }), /MONITOR_PII_BLOCKED/);
  assert.throws(() => assertSafeEvent({ kind: 'settlement_audit', payment_proof: '0xabc' }), /MONITOR_PII_BLOCKED/);
  assert.throws(() => assertSafeEvent({ kind: 'verify', api_key: 'sk_live_example' }), /MONITOR_PII_BLOCKED/);
});

test('drops user agents that look like secrets', () => {
  const event = buildEvent('preview', {
    method: 'POST',
    url: '/api/preview-exposure',
    headers: { 'user-agent': 'Bearer sk_live_abc' }
  }, 200);
  assert.strictEqual(event.ua, '');
});

test('funnel notes the first missing machine step', () => {
  const empty = Object.fromEntries(KINDS.map((kind) => [kind.id, 0]));
  assert.match(funnel(empty).notes[0], /No discovery fetches/);
  const discovered = { ...empty, discovery_llms: 3 };
  assert.match(funnel(discovered).notes[0], /no free preview/);
  const previewed = { ...discovered, preview: 2 };
  assert.match(funnel(previewed).notes[0], /402 challenges are still at zero/);
  const challenged = { ...previewed, challenge_audit: 1 };
  assert.match(funnel(challenged).notes[0], /no paid screen or audit settlement/);
});

test('admin cookie token is derived from the secret and compared safely', () => {
  const token = cookieToken('owner-secret');
  assert.strictEqual(token.length, 64);
  assert.strictEqual(timingSafeEqualText(token, cookieToken('owner-secret')), true);
  assert.strictEqual(timingSafeEqualText(token, cookieToken('other-secret')), false);
});

test('discovery files still advertise the live catalog', () => {
  assert.match(readDiscovery('llms').body, /https:\/\/korsigil.com\/api\/preview-exposure/);
  assert.match(readDiscovery('catalog').body, /https:\/\/korsigil.com\/api\/mcp\/server-card/);
  assert.match(readDiscovery('plugin').body, /korsigil_sb464_admt_gatekeeper_2027/);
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

test('parseCount reads Redis GET and MGET values', () => {
  assert.strictEqual(parseCount({ result: '4' }), 4);
  assert.strictEqual(parseCount({ result: 7 }), 7);
  assert.strictEqual(parseCount('3'), 3);
  assert.strictEqual(parseCount(2), 2);
  assert.strictEqual(parseCount({ result: null }), 0);
  assert.strictEqual(parseCount(null), 0);
});

test('tallied event counts match recorded discovery and audit rows', () => {
  const counts = tallyEvents([
    { kind: 'discovery_llms' },
    { kind: 'discovery_llms' },
    { kind: 'challenge_audit' },
    { kind: 'unknown' }
  ]);
  assert.strictEqual(counts.discovery_llms, 2);
  assert.strictEqual(counts.challenge_audit, 1);
  assert.strictEqual(counts.preview, 0);
  assert.ok(funnel(counts).discovery > 0);
});

test('monitor work does not change live prices', () => {
  assert.strictEqual(PLANS.audit.amountUsd, 49);
  assert.strictEqual(PLANS.screen.amountUsd, 9);
  assert.strictEqual(PLANS.growth.amountUsd, 997);
  assert.strictEqual(PLANS.enterprise.amountUsd, 2997);
});

process.stdout.write('all monitor tests passed\n');
