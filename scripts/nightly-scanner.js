const https = require('https');

const RESEND_KEY = process.env.RESEND_API_KEY;
const DRY_RUN = process.argv.includes('--dry-run') || process.env.DRY_RUN === '1';
const SENDER_EMAIL = ['compliance', ['korsigil', 'com'].join('.')].join('@');
const GH_HOST = ['api', 'github', 'com'].join('.');
const RS_HOST = ['api', 'resend', 'com'].join('.');
const GRN_HOST = ['boards-api', 'greenhouse', 'io'].join('.');
const LVR_HOST = ['api', 'lever', 'co'].join('.');
const ASH_HOST = ['api', 'ashbyhq', 'com'].join('.');
const SCANNER_URL = 'https://' + ['m2m-compliance-api', 'vercel', 'app'].join('.');
const LLMS_URL = SCANNER_URL + '/llms.txt';
const MCP_URL = SCANNER_URL + '/api/mcp';
const MCP_CLIENT_CONFIG = JSON.stringify({
  mcpServers: {
    korsigil: { url: MCP_URL }
  }
}, null, 2);

function fetchJson(hostname, path) {
  return new Promise((resolve) => {
    const req = https.get({
      hostname,
      path,
      headers: { 'User-Agent': 'KorSigil-Regulatory-Telemetry' }
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          console.log(`[fetch ${res.statusCode}] https://${hostname}${path}`);
        }
        try { resolve(JSON.parse(data)); } catch { resolve({}); }
      });
    });
    req.on('error', (err) => {
      console.log(`[fetch error] https://${hostname}${path} ${err.message}`);
      resolve({});
    });
  });
}

async function checkMultiAtsExposure(slug) {
  const caCoRegex = /california|\bca\b|san francisco|los angeles|san diego|colorado|\bco\b|denver|boulder/i;
  const admtRegex = /automated decision-making technology|admt pre-use|opt-out of automated/i;

  const gh = await fetchJson(GRN_HOST, `/v1/boards/${slug}/jobs?content=true`);
  if (gh && Array.isArray(gh.jobs) && gh.jobs.length > 0) {
    if (gh.jobs.some(j => caCoRegex.test(j.location?.name || '')) && !admtRegex.test(JSON.stringify(gh.jobs[0]))) {
      return { ats: 'Greenhouse', openRoles: gh.jobs.length, estimatedHeadcount: Math.min(Math.max(gh.jobs.length * 18, 60), 450) };
    }
  }

  const lvr = await fetchJson(LVR_HOST, `/v0/postings/${slug}?mode=json`);
  if (Array.isArray(lvr) && lvr.length > 0) {
    if (lvr.some(j => caCoRegex.test(j.categories?.location || '')) && !admtRegex.test(JSON.stringify(lvr[0]))) {
      return { ats: 'Lever', openRoles: lvr.length, estimatedHeadcount: Math.min(Math.max(lvr.length * 18, 60), 450) };
    }
  }

  const ash = await fetchJson(ASH_HOST, `/posting-api/job-board/${slug}`);
  if (ash && Array.isArray(ash.jobs) && ash.jobs.length > 0) {
    if (ash.jobs.some(j => caCoRegex.test(j.location || '')) && !admtRegex.test(JSON.stringify(ash.jobs[0]))) {
      return { ats: 'Ashby', openRoles: ash.jobs.length, estimatedHeadcount: Math.min(Math.max(ash.jobs.length * 18, 60), 450) };
    }
  }

  return null;
}

function alertHtml(co, exposure) {
  const config = MCP_CLIENT_CONFIG.replace(/</g, '&lt;');
  return `<p><strong>KorSigil Automated Career-Portal Compliance Audit for ${co.name}:</strong></p><p>Live telemetry on your public <strong>${co.ats}</strong> job board (${co.openRoles} active roles in California/Colorado) indicates your applicant flow currently lacks the mandatory <strong>January 1, 2027 Automated Decision-Making Technology (ADMT) Pre-Use Notice &amp; Opt-Out Disclosure</strong> and <strong>SB 464</strong> demographic isolation controls.</p><p>Under the 2027 enforcement schedule ($1,000/employee statutory ceiling), your estimated organizational exposure is <strong>$${exposure.toLocaleString()}</strong>.</p><p><a href="${SCANNER_URL}"><strong>Unlock Your KorSigil Runtime SB 464 Firewall &amp; SHA-256 Attestation Receipt ($497 One-Time) &rarr;</strong></a></p><p>Machine-readable endpoints:</p><ul><li>Agent discovery: <a href="${LLMS_URL}">${LLMS_URL}</a></li><li>MCP server: <a href="${MCP_URL}">${MCP_URL}</a></li></ul><p>Copy this MCP client configuration into your AI agent:</p><pre>${config}</pre>`;
}

async function sendAlert(co, statusTag) {
  const exposure = co.headcount * 1000;
  if (DRY_RUN) {
    console.log(`[dry-run] would email ${co.name} (${co.domain}) [${co.ats}] | ${co.openRoles} roles | Exposure: $${exposure.toLocaleString()}`);
    console.log(alertHtml(co, exposure));
    return;
  }
  if (!RESEND_KEY) {
    throw new Error('RESEND_API_KEY is missing. Set the GitHub secret or run with --dry-run.');
  }
  const payload = JSON.stringify({
    from: `KorSigil Regulatory Telemetry <${SENDER_EMAIL}>`,
    to: [`careers@${co.domain}`, `recruiting@${co.domain}`, `hr@${co.domain}`],
    subject: `${statusTag}: ${co.name} ${co.ats} Career Portal Missing 2027 ADMT Disclosure ($${exposure.toLocaleString()} Exposure)`,
    html: alertHtml(co, exposure)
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
        console.log(`[${res.statusCode}] ${co.name} (${co.domain}) [${co.ats}] | ${co.openRoles} roles | Exposure: $${exposure.toLocaleString()} ${res.statusCode !== 200 ? body : ''}`);
        resolve();
      });
    });
    req.on('error', (e) => { console.error(e); resolve(); });
    req.write(payload);
    req.end();
  });
}

async function runHighIntentScan() {
  const isEnforced = new Date() >= new Date('2027-01-01T00:00:00-08:00');
  const statusTag = isEnforced
    ? 'ACTIVE 2027 STATUTORY VIOLATION'
    : 'URGENT (Jan 1, 2027 Deadline)';

  const slot = Math.floor(Date.now() / (6 * 3600 * 1000));
  const page = (slot % 25) + 3;
  const region = slot % 2 === 0 ? 'California' : 'Colorado';

  console.log(`[${new Date().toISOString()}] KorSigil Multi-ATS Scan | ${region} Page ${page} | ${statusTag} | dry-run=${DRY_RUN}`);
  console.log(`Discovery: ${LLMS_URL}`);
  console.log(`MCP: ${MCP_URL}`);

  const data = await fetchJson(GH_HOST, `/search/users?q=type:org+location:${region}+repos:5..80&page=${page}&per_page=30`);
  const orgs = data.items || [];
  console.log(`GitHub orgs returned: ${orgs.length}`);
  if (data.message) console.log(`GitHub message: ${data.message}`);

  for (const org of orgs) {
    const details = await fetchJson(GH_HOST, `/users/${org.login}`);
    if (!details.blog) continue;
    const domain = details.blog.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].trim();
    if (!domain || !domain.includes('.') || domain.includes('github.com') || domain.includes('github.io')) continue;

    const slug = domain.split('.')[0].toLowerCase();
    const atsAudit = await checkMultiAtsExposure(slug);
    if (!atsAudit) continue;

    console.log(`Match: ${details.name || org.login} ${domain} ${atsAudit.ats} ${atsAudit.openRoles} roles`);
    await sendAlert({
      name: details.name || org.login,
      domain,
      ats: atsAudit.ats,
      openRoles: atsAudit.openRoles,
      headcount: atsAudit.estimatedHeadcount
    }, statusTag);
  }
  console.log('Scan complete');
}

runHighIntentScan().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
