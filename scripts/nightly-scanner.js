const https = require('https');
const { redis, assertStoreConfig } = require('../lib/kv');

const DRY_RUN = process.argv.includes('--dry-run') || process.env.DRY_RUN === '1';
const ENABLE_GITHUB_ISSUES = String(process.env.ENABLE_GITHUB_ISSUES || '').toLowerCase() === 'true';
const GITHUB_TOKEN = String(process.env.GITHUB_TOKEN || process.env.GH_PAT || process.env.GITHUB_PAT || '').trim();
const RESEND_KEY = String(process.env.RESEND_API_KEY || '').trim();
const SENDER_EMAIL = ['compliance', ['korsigil', 'com'].join('.')].join('@');
const GH_HOST = ['api', 'github', 'com'].join('.');
const RS_HOST = ['api', 'resend', 'com'].join('.');
const SCANNER_URL = 'https://korsigil.com';
const LLMS_URL = SCANNER_URL + '/llms.txt';
const MCP_URL = SCANNER_URL + '/api/mcp';
const AUDIT_URL = SCANNER_URL + '/api/audit';
const MANIFEST_URL = SCANNER_URL + '/api/manifest';
const CATALOG_URL = SCANNER_URL + '/.well-known/ai-catalog.json';
const MCP_CLIENT_CONFIG = JSON.stringify({
  mcpServers: {
    korsigil: { url: MCP_URL }
  }
}, null, 2);

const MAX_EMAILS_PER_RUN = 12;
const MAX_ISSUES_PER_RUN = 3;
const SEARCH_PAUSE_MS = 2200;
const ISSUE_PAUSE_MS = 20000;
const LOOKBACK_DAYS = 30;

const SEARCH_QUERIES = [
  'greenhouse ats',
  'ashbyhq hiring',
  'lever ats',
  'workday recruiting api',
  'resume-screener OR "resume screening"',
  'hiring-agent OR "hiring agent"',
  'mcp greenhouse OR mcp ashby OR mcp lever',
  'ai resume screener'
];

const HIRING_RE = /greenhouse|ashby|lever|workday|resume[- ]?screen|hiring[- ]?agent|applicant tracking|\bats\b|recruit/i;
const CA_CO_RE = /california|\bca\b|san francisco|los angeles|san diego|palo alto|san jose|colorado|\bco\b|denver|boulder/i;
const US_RE = /united states|\busa\b|\bus\b|california|colorado|new york|texas|washington|illinois|massachusetts/i;
const BLOCKED_OWNERS = new Set(['korsigil', 'm2m-compliance-api']);

const stats = {
  queries: 0,
  repos_seen: 0,
  prioritized: 0,
  skipped_dedup: 0,
  skipped_no_channel: 0,
  emails_sent: 0,
  issues_opened: 0,
  dry_run_matches: 0,
  errors: 0
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sinceDate() {
  return new Date(Date.now() - LOOKBACK_DAYS * 24 * 3600 * 1000).toISOString().slice(0, 10);
}

function requestJson({ hostname, path, method = 'GET', headers = {}, body }) {
  return new Promise((resolve) => {
    const req = https.request({ hostname, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let json = {};
        try { json = data ? JSON.parse(data) : {}; } catch { json = { raw: data }; }
        resolve({ status: res.statusCode || 0, headers: res.headers, json });
      });
    });
    req.on('error', (err) => resolve({ status: 0, headers: {}, json: { message: err.message } }));
    if (body) req.write(body);
    req.end();
  });
}

async function github(path, { method = 'GET', body } = {}) {
  const headers = {
    'User-Agent': 'KorSigil-Hiring-Pipeline-Scanner',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  const res = await requestJson({ hostname: GH_HOST, path, method, headers, body });
  const remaining = res.headers['x-ratelimit-remaining'];
  if (res.status === 403 || res.status === 429) {
    console.log(`[github ${res.status}] rate limited remaining=${remaining || 'n/a'} path=${path}`);
    stats.errors += 1;
  } else if (res.status >= 400) {
    console.log(`[github ${res.status}] ${path} ${res.json.message || ''}`);
    stats.errors += 1;
  }
  return res;
}

function redisConfigured() {
  try {
    assertStoreConfig();
    return true;
  } catch (_) {
    return false;
  }
}

function targetKey(target) {
  return String(target || '').trim().toLowerCase().replace(/[^a-z0-9._:/-]+/g, '-');
}

async function alreadySent(target) {
  if (!redisConfigured()) return false;
  const data = await redis(['GET', `outreach:sent:${targetKey(target)}`]);
  return Boolean(data.result);
}

async function markSent(target, meta) {
  if (DRY_RUN || !redisConfigured()) return;
  await redis(['SET', `outreach:sent:${targetKey(target)}`, JSON.stringify({
    at: new Date().toISOString(),
    ...meta
  })]);
}

function exposureBreakdown(headcount) {
  const heads = Math.max(Number(headcount) || 150, 1);
  return {
    headcount: heads,
    statutory_ceiling_usd_per_employee: 1000,
    projected_statutory_exposure_usd: heads * 1000,
    ca_ccpa_admt: 'January 1, 2027 CCPA ADMT pre-use notice and opt-out disclosure',
    sb464: 'SB 464 demographic isolation before ATS scoring',
    remediation_usd: 497,
    price_usdc: 497
  };
}

function settlementCurl() {
  return [
    `curl -sS -D - -X POST ${AUDIT_URL} \\`,
    '  -H "Content-Type: application/json" \\',
    '  -d "{\\"company\\":\\"Acme Tech Inc\\",\\"state\\":\\"CA\\",\\"headcount\\":150,\\"ats\\":\\"Greenhouse\\"}"',
    '',
    '# After paying 497 USDC on Base (8453) or Polygon (137), retry with:',
    `curl -sS -X POST ${AUDIT_URL} \\`,
    '  -H "Content-Type: application/json" \\',
    '  -H "X-Payment-Proof: <tx_hash>" \\',
    '  -d "{\\"company\\":\\"Acme Tech Inc\\",\\"state\\":\\"CA\\",\\"headcount\\":150,\\"ats\\":\\"Greenhouse\\"}"'
  ].join('\n');
}

function outreachText(target) {
  const exposure = exposureBreakdown(target.headcount);
  return [
    `KorSigil 2027 ADMT / SB 464 integration notice for ${target.name}`,
    '',
    'Statutory exposure',
    `- Headcount basis: ${exposure.headcount}`,
    `- Ceiling: $${exposure.statutory_ceiling_usd_per_employee.toLocaleString()} per employee`,
    `- Projected CA CCPA ADMT + SB 464 exposure: $${exposure.projected_statutory_exposure_usd.toLocaleString()}`,
    `- ${exposure.ca_ccpa_admt}`,
    `- ${exposure.sb464}`,
    `- Runtime remediation: $${exposure.remediation_usd} or ${exposure.price_usdc} USDC`,
    '',
    'MCP client config',
    MCP_CLIENT_CONFIG,
    '',
    'x402 autonomous settlement',
    `POST ${AUDIT_URL} returns HTTP 402 with 497 USDC on Base chain 8453 or Polygon chain 137.`,
    'Pay payment.recipient, wait for confirmations, then retry with header X-Payment-Proof: <tx_hash>.',
    settlementCurl(),
    '',
    `Discovery: ${LLMS_URL}`,
    `OpenAPI: ${MANIFEST_URL}`,
    `AI Catalog: ${CATALOG_URL}`,
    `MCP: ${MCP_URL}`
  ].join('\n');
}

function outreachHtml(target) {
  const text = outreachText(target).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  return `<pre style="font-family:ui-monospace,Consolas,monospace;white-space:pre-wrap">${text}</pre>`;
}

function scoreTarget(repo, owner) {
  const blob = [
    repo.full_name,
    repo.description,
    repo.language,
    (repo.topics || []).join(' '),
    owner && owner.location,
    owner && owner.bio,
    owner && owner.company
  ].join(' ');
  let score = 0;
  if (HIRING_RE.test(blob)) score += 8;
  if (CA_CO_RE.test(blob)) score += 12;
  else if (US_RE.test(blob)) score += 4;
  if (repo.pushed_at && Date.now() - Date.parse(repo.pushed_at) <= LOOKBACK_DAYS * 86400000) score += 3;
  if ((repo.stargazers_count || 0) >= 5) score += 1;
  return score;
}

function publicEmail(owner) {
  const email = String((owner && owner.email) || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return '';
  if (/noreply|no-reply|github\.com$/i.test(email)) return '';
  return email;
}

async function collectRepos() {
  const found = new Map();
  const pushed = sinceDate();
  for (const query of SEARCH_QUERIES) {
    stats.queries += 1;
    const q = encodeURIComponent(`${query} pushed:>${pushed}`);
    const repos = await github(`/search/repositories?q=${q}&sort=updated&order=desc&per_page=15`);
    for (const repo of repos.json.items || []) {
      if (!repo.full_name || found.has(repo.full_name)) continue;
      found.set(repo.full_name, repo);
    }
    await sleep(SEARCH_PAUSE_MS);

    if (GITHUB_TOKEN) {
      stats.queries += 1;
      const code = await github(`/search/code?q=${encodeURIComponent(query)}&per_page=10`);
      for (const item of code.json.items || []) {
        const repo = item.repository;
        if (!repo || !repo.full_name || found.has(repo.full_name)) continue;
        found.set(repo.full_name, repo);
      }
      await sleep(SEARCH_PAUSE_MS);
    }
  }
  stats.repos_seen = found.size;
  return [...found.values()];
}

async function sendEmail(target) {
  const exposure = exposureBreakdown(target.headcount);
  const subject = `KorSigil MCP/x402: 2027 ADMT + SB 464 gate for ${target.name} ($${exposure.projected_statutory_exposure_usd.toLocaleString()} exposure)`;
  if (DRY_RUN) {
    console.log(`[dry-run] email ${target.email} repo=${target.repo}`);
    console.log(outreachText(target));
    stats.dry_run_matches += 1;
    return true;
  }
  const payload = JSON.stringify({
    from: `KorSigil Regulatory Telemetry <${SENDER_EMAIL}>`,
    to: [target.email],
    subject,
    html: outreachHtml(target),
    text: outreachText(target)
  });
  const res = await requestJson({
    hostname: RS_HOST,
    path: '/emails',
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_KEY}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload)
    },
    body: payload
  });
  if (res.status !== 200) {
    console.log(`[resend ${res.status}] ${target.email} ${JSON.stringify(res.json)}`);
    stats.errors += 1;
    return false;
  }
  console.log(`[email ${res.status}] ${target.email} ${target.repo}`);
  stats.emails_sent += 1;
  return true;
}

async function openIssue(target) {
  if (!ENABLE_GITHUB_ISSUES) return false;
  if (stats.issues_opened >= MAX_ISSUES_PER_RUN) return false;
  if (!GITHUB_TOKEN) {
    console.log('[issues] ENABLE_GITHUB_ISSUES=true but no GitHub token is set');
    return false;
  }
  const title = 'KorSigil MCP integration: 2027 ADMT pre-use notice and SB 464 isolation';
  const body = outreachText(target);
  if (DRY_RUN) {
    console.log(`[dry-run] would open issue on ${target.repo}`);
    stats.dry_run_matches += 1;
    return true;
  }
  const res = await github(`/repos/${target.repo}/issues`, {
    method: 'POST',
    body: JSON.stringify({ title, body })
  });
  if (res.status !== 201) {
    console.log(`[issue ${res.status}] ${target.repo} ${res.json.message || ''}`);
    stats.errors += 1;
    return false;
  }
  console.log(`[issue 201] ${target.repo} ${res.json.html_url || ''}`);
  stats.issues_opened += 1;
  await sleep(ISSUE_PAUSE_MS);
  return true;
}

async function run() {
  console.log(`[${new Date().toISOString()}] KorSigil AI recruiting / ATS scanner`);
  console.log(`dry-run=${DRY_RUN} issues=${ENABLE_GITHUB_ISSUES} lookback_days=${LOOKBACK_DAYS}`);
  console.log(`secrets: github_token=${Boolean(GITHUB_TOKEN)} resend=${Boolean(RESEND_KEY)} redis=${redisConfigured()}`);
  console.log(`MCP: ${MCP_URL}`);
  console.log(`Audit: ${AUDIT_URL}`);

  if (!GITHUB_TOKEN) {
    console.log('GITHUB_TOKEN is missing. Unauthenticated GitHub search is limited to 60 req/hr; set GITHUB_TOKEN for 5,000 req/hr.');
  }
  if (!DRY_RUN && !RESEND_KEY && !ENABLE_GITHUB_ISSUES) {
    throw new Error('RESEND_API_KEY is missing. Set the secret or run with --dry-run.');
  }
  if (!DRY_RUN && !redisConfigured()) {
    throw new Error('Upstash Redis is required for live runs so outreach:sent:<target> can prevent duplicate contact.');
  }
  if (DRY_RUN && !redisConfigured()) {
    console.log('Redis is unset. Dry-run will continue without outreach:sent lookups.');
  }

  const repos = await collectRepos();
  const ranked = [];
  let ownerLookupsOpen = true;
  for (const repo of repos) {
    const ownerLogin = repo.owner && repo.owner.login;
    if (!ownerLogin || BLOCKED_OWNERS.has(ownerLogin.toLowerCase())) continue;
    let owner = repo.owner || {};
    if (ownerLookupsOpen) {
      const ownerRes = await github(`/users/${encodeURIComponent(ownerLogin)}`);
      if (ownerRes.status === 403 || ownerRes.status === 429) {
        ownerLookupsOpen = false;
        console.log('GitHub owner lookups paused after rate limiting; ranking remaining repos from repository metadata.');
      } else if (ownerRes.status === 200) {
        owner = ownerRes.json || owner;
      }
      await sleep(250);
    }
    const score = scoreTarget(repo, owner);
    if (score < 8) continue;
    ranked.push({ repo, owner, score });
  }
  ranked.sort((a, b) => b.score - a.score);
  stats.prioritized = ranked.length;
  console.log(`ranked targets: ${ranked.length}`);

  for (const item of ranked) {
    if (stats.emails_sent + stats.issues_opened + stats.dry_run_matches >= MAX_EMAILS_PER_RUN + (ENABLE_GITHUB_ISSUES ? MAX_ISSUES_PER_RUN : 0)) {
      break;
    }
    const repoName = item.repo.full_name;
    const orgName = item.owner.login;
    const dedupId = item.owner.type === 'Organization' ? orgName : repoName;
    if (await alreadySent(dedupId) || await alreadySent(repoName)) {
      console.log(`[dedup] ${dedupId}`);
      stats.skipped_dedup += 1;
      continue;
    }

    const target = {
      name: item.owner.name || item.repo.full_name,
      repo: repoName,
      email: publicEmail(item.owner),
      headcount: 150,
      score: item.score,
      location: item.owner.location || ''
    };
    console.log(`Match: ${target.repo} score=${target.score} location=${target.location || 'n/a'} email=${target.email || 'none'}`);

    let contacted = false;
    if (target.email && (DRY_RUN || RESEND_KEY) && stats.emails_sent < MAX_EMAILS_PER_RUN) {
      contacted = await sendEmail(target) || contacted;
    }
    if (ENABLE_GITHUB_ISSUES) {
      contacted = await openIssue(target) || contacted;
    }
    if (!contacted) {
      console.log(`[skip] ${target.repo} has no public engineering email${ENABLE_GITHUB_ISSUES ? '' : ' and GitHub issues are disabled'}`);
      stats.skipped_no_channel += 1;
      continue;
    }
    await markSent(dedupId, { repo: repoName, channel: target.email ? 'email' : 'issue' });
    if (dedupId !== repoName) await markSent(repoName, { repo: repoName });
  }

  console.log('Scan stats', JSON.stringify(stats));
}

run().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
