const assert = require('assert');
const {
  buildStripeChallenge,
  parseAuthParams,
  decodeJsonParam,
  settleMppPayment,
  readMppCredential
} = require('../lib/mpp');

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => process.stdout.write(`ok ${name}\n`));
}

async function run() {
  const previousSecret = process.env.STRIPE_SECRET_KEY;
  const previousProfile = process.env.STRIPE_PROFILE_ID;
  process.env.STRIPE_SECRET_KEY = 'sk_test_mpp_challenge_signing_secret';
  process.env.STRIPE_PROFILE_ID = 'profile_test_korsigilmppchallenge01';

  await test('stripe MPP challenge carries required SPT fields for each paid tier', async () => {
    const tiers = [
      ['guard_call', '100', '/api/guard-outbound'],
      ['screen', '900', '/api/screen-candidate'],
      ['audit', '4900', '/api/audit']
    ];
    for (const [tier, amount, path] of tiers) {
      const challenge = await buildStripeChallenge({ tier, path, description: `KorSigil ${tier}` });
      assert.ok(challenge, `expected MPP challenge for ${tier}`);
      const parsed = parseAuthParams(challenge.wwwAuthenticate)[0];
      assert.strictEqual(parsed.method, 'stripe');
      assert.strictEqual(parsed.intent, 'charge');
      assert.strictEqual(parsed.realm, 'korsigil.com');
      assert.ok(parsed.id);
      assert.ok(parsed.request);
      assert.ok(parsed.expires);
      const request = decodeJsonParam(parsed.request);
      assert.strictEqual(request.amount, amount);
      assert.strictEqual(request.currency, 'usd');
      assert.strictEqual(request.decimals, 2);
      assert.strictEqual(request.methodDetails.networkId, 'profile_test_korsigilmppchallenge01');
      assert.deepStrictEqual(request.methodDetails.paymentMethodTypes, ['card', 'link']);
      assert.strictEqual(challenge.body.amount, amount);
      assert.strictEqual(challenge.body.network_id, 'profile_test_korsigilmppchallenge01');
    }
  });

  await test('MPP credential reader accepts Authorization Payment and ignores Bearer keys', async () => {
    assert.strictEqual(readMppCredential({ headers: { authorization: 'Bearer sk_live_abc' } }), '');
    assert.strictEqual(readMppCredential({ headers: { authorization: 'Payment abc123' } }), 'abc123');
    assert.strictEqual(readMppCredential({ headers: { 'payment-authorization': 'Payment xyz' } }), 'xyz');
  });

  await test('malformed MPP credentials return a fresh 402-class error without charging', async () => {
    const result = await settleMppPayment({ headers: { authorization: 'Payment not-valid' } }, 'screen');
    assert.strictEqual(result.error_code, 'malformed-credential');
  });

  await test('quoted STRIPE_PROFILE_ID still builds a stripe challenge', async () => {
    process.env.STRIPE_PROFILE_ID = '"profile_test_korsigilmppchallenge01"';
    const challenge = await buildStripeChallenge({ tier: 'audit', path: '/api/audit' });
    assert.ok(challenge);
    const parsed = parseAuthParams(challenge.wwwAuthenticate)[0];
    const request = decodeJsonParam(parsed.request);
    assert.strictEqual(request.methodDetails.networkId, 'profile_test_korsigilmppchallenge01');
    process.env.STRIPE_PROFILE_ID = 'profile_test_korsigilmppchallenge01';
  });

  if (previousSecret === undefined) delete process.env.STRIPE_SECRET_KEY;
  else process.env.STRIPE_SECRET_KEY = previousSecret;
  if (previousProfile === undefined) delete process.env.STRIPE_PROFILE_ID;
  else process.env.STRIPE_PROFILE_ID = previousProfile;

  process.stdout.write('all mpp tests passed\n');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
