const crypto = require('crypto');
const { provisionStripeApiKey } = require('../../lib/payment');
const { buildReceipt, getReceipt, getReceiptBySession, saveReceipt } = require('../../lib/receipts');

const PRODUCT = 'korsigil-2027-admt';
const PRICE_CENTS = 49700;

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (typeof req.body === 'string') return resolve(req.body);
    if (Buffer.isBuffer(req.body)) return resolve(req.body.toString('utf8'));
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function verifyStripeSignature(rawBody, header, secret) {
  const parts = String(header || '').split(',').reduce((acc, item) => {
    const [key, value] = item.split('=');
    if (key && value) acc[key.trim()] = value.trim();
    return acc;
  }, {});
  if (!parts.t || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  const actual = Buffer.from(parts.v1, 'hex');
  const wanted = Buffer.from(expected, 'hex');
  return actual.length === wanted.length && crypto.timingSafeEqual(actual, wanted);
}

function isEligible(session) {
  return session
    && session.payment_status === 'paid'
    && session.amount_total === PRICE_CENTS
    && session.currency === 'usd'
    && session.metadata
    && session.metadata.product === PRODUCT;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error_code: 'METHOD_NOT_ALLOWED' });
  const secret = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim().replace(/^['"]|['"]$/g, '');
  if (!secret) return res.status(503).json({ error_code: 'WEBHOOK_UNAVAILABLE' });

  const rawBody = await readRawBody(req);
  if (!verifyStripeSignature(rawBody, req.headers['stripe-signature'], secret)) {
    return res.status(400).json({ error_code: 'WEBHOOK_SIGNATURE_INVALID' });
  }

  let event;
  try { event = JSON.parse(rawBody); } catch (_) {
    return res.status(400).json({ error_code: 'WEBHOOK_PAYLOAD_INVALID' });
  }

  if (event.type !== 'checkout.session.completed') {
    return res.status(200).json({ received: true });
  }

  const session = event.data && event.data.object;
  if (!isEligible(session)) {
    return res.status(200).json({ received: true });
  }

  try {
    await provisionStripeApiKey(session.id, 1);
    let record = await getReceiptBySession(session.id);
    if (!record) {
      const built = buildReceipt(session);
      record = await getReceipt(built.receipt_id);
      record = record ? await saveReceipt(record) : await saveReceipt(built);
    }
    return res.status(200).json({ received: true, provisioned: true, receipt_id: record.receipt_id });
  } catch (_) {
    return res.status(503).json({ error_code: 'RECEIPT_STORE_UNAVAILABLE' });
  }
};

module.exports.config = { api: { bodyParser: false } };
