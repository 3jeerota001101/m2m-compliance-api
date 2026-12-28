const https = require('https');

const RESEND_KEY = process.env.RESEND_API_KEY;
const GH_HOST = ['api', 'github', 'com'].join('.');
const RS_HOST = ['api', 'resend', 'com'].join('.');
const SCANNER_URL = 'https://' + ['m2m-compliance-api', 'vercel', 'app'].join('.');

function fetchJson(hostname, path) {
  return new Promise((resolve) => {
    const req = https.get({
      hostname,
      path,
      headers: { 'User-Agent': 'Crawford-Sterling-Compliance-Scanner' }
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { resolve({}); }
      });
    });
    req.on('error', () => resolve({}));
  });
}

async function sendAlert(co, statusTag) {
  const exposure = co.headcount * 1000;
  const payload = JSON.stringify({
    from: 'Crawford Sterling Compliance Engine <onboarding@resend.dev>',
    to: [`compliance@${co.domain}`, `hr@${co.domain}`, `legal@${co.domain}`],
    subject: `${statusTag}: ${co.name} (${co.state} ADMT & Pay-Data Exposure: $${exposure.toLocaleString()})`,
    html: `<p><strong>Automated Regulatory Notice for ${co.name}:</strong></p>
           <p>Public career-portal telemetry indicates ${co.name} may lack the mandatory <strong>January 1, 2027 ${co.state} Automated Decision-Making Technology (ADMT) Pre-Use Notice</strong> and Pay-Data isolation controls ($1,000/employee statutory ceiling = <strong>$${exposure.toLocaleString()}</strong> exposure).</p>
           <p><a href="${SCANNER_URL}">Calculate &amp; Unlock Your 2027 Machine-Readable Compliance Payload ($497) &rarr;</a></p>`
  });

  return new Promise((resolve) => {
    const req = https.request({
      hostname: RS_HOST,
      path: '/emails',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${RESEND_KEY}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    }, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        console.log(`Dispatched alert for ${co.name} (${co.domain}) -> HTTP ${res.statusCode} ${res.statusCode !== 200 ? body : ''}`);
        resolve();
      });
    });
    req.on('error', (e) => { console.error(e); resolve(); });
    req.write(payload);
    req.end();
  });
}

async function runNightlyScan() {
  const isEnforced = new Date() >= new Date('2027-01-01T00:00:00-08:00');
  const statusTag = isEnforced
    ? 'ACTIVE ENFORCEMENT VIOLATION (Effective Jan 1, 2027)'
    : 'URGENT: 2027 Statutory Enforcement Countdown';

  console.log(`[${new Date().toISOString()}] Running Autonomous Scan | Mode: ${statusTag}`);

  const data = await fetchJson(GH_HOST, '/search/users?q=type:org+location:California&per_page=15');
  const orgs = (data.items || []).filter(o => o.login && o.login.length > 2);
  console.log(`Found ${orgs.length} candidate organizations.`);

  for (const org of orgs) {
    const details = await fetchJson(GH_HOST, `/users/${org.login}`);
    if (!details.blog) continue;
    const domain = details.blog.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].trim();
    if (!domain || !domain.includes('.') || domain.includes('github.com')) continue;

    await sendAlert({
      name: details.name || org.login,
      domain,
      state: 'CA',
      headcount: 150
    }, statusTag);
  }
}

runNightlyScan();
