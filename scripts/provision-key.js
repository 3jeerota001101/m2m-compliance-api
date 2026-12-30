const credits = process.argv[2] || '1';
const { APP_URL } = require('../lib/canonical');
const base = APP_URL;
const secret = process.env.ADMIN_SECRET;

if (!secret) {
  console.error('Set ADMIN_SECRET before provisioning a key.');
  process.exit(1);
}

fetch(`${base}/api/admin/keys`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${secret}`,
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({ credits: Number(credits) })
}).then(async (res) => {
  const body = await res.json();
  if (!res.ok) {
    console.error(body);
    process.exit(1);
  }
  console.log(JSON.stringify(body, null, 2));
}).catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
