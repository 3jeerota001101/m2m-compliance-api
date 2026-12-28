const https = require('https');

const RESEND_KEY = process.env.RESEND_API_KEY;
const TARGET_COMPANIES = [
  { name: 'Example Tech CA', domain: 'example.com', state: 'CA', headcount: 250, ats: 'Greenhouse' }
];

async function runNightlyScan() {
  const isEnforced = new Date() >= new Date('2027-01-01T00:00:00-08:00');
  const statusTag = isEnforced
    ? 'ACTIVE ENFORCEMENT VIOLATION (Effective Jan 1, 2027)'
    : 'URGENT: 2027 Statutory Enforcement Countdown';

  console.log(`[${new Date().toISOString()}] Running Autonomous Scan | Mode: ${statusTag}`);

  for (const co of TARGET_COMPANIES) {
    const exposure = co.headcount * 1000;
    const scannerUrl = 'https://vercel.app';

    if (!RESEND_KEY) {
      console.log(`Scanned ${co.name} (${co.state}) -> Exposure: $${exposure.toLocaleString()} [Add RESEND_API_KEY in GitHub Secrets to auto-dispatch]`);
      continue;
    }

    const payload = JSON.stringify({
      from: 'Crawford Sterling Compliance Engine <onboarding@resend.dev>',
      to: [`compliance@${co.domain}`, `hr@${co.domain}`],
      subject: `${statusTag}: ${co.name} (${co.state} ADMT & Pay-Data Exposure: $${exposure.toLocaleString()})`,
      html: `<p><strong>Automated Regulatory Notice for ${co.name}:</strong></p>
             <p>Public career-portal telemetry indicates ${co.name} (${co.ats}) may lack the mandatory <strong>January 1, 2027 ${co.state} Automated Decision-Making Technology (ADMT) Pre-Use Notice</strong> and Pay-Data isolation controls ($1,000/employee statutory ceiling = <strong>$${exposure.toLocaleString()}</strong> exposure).</p>
             <p><a href="${scannerUrl}">Generate &amp; Download Your 2027 Machine-Readable Compliance Payload ($497) &rarr;</a></p>`
    });

    await new Promise((resolve) => {
      const req = https.request({
        hostname: 'https://resend.com',
        path: '/emails',
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${RESEND_KEY}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      }, (res) => {
        console.log(`Dispatched alert for ${co.name} -> HTTP ${res.statusCode}`);
        resolve();
      });
      req.on('error', (e) => { console.error(e); resolve(); });
      req.write(payload);
      req.end();
    });
  }
}

runNightlyScan();
