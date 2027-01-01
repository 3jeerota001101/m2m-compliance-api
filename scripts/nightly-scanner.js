const https = require('https');
const { redis, assertStoreConfig } = require('../lib/kv');

const DRY_RUN = process.argv.includes('--dry-run') || process.env.DRY_RUN === '1';
const GITHUB_TOKEN = String(process.env.GH_PAT || process.env.GITHUB_PAT || process.env.GITHUB_TOKEN || '').trim();
const RESEND_KEY = String(process.env.RESEND_API_KEY || '').trim();
const SENDER_EMAIL = ['compliance', ['korsigil', 'com'].join('.')].join('@');
const GH_HOST = ['api', 'github', 'com'].join('.');
const RS_HOST = ['api', 'resend', 'com'].join('.');
const SCANNER_URL = 'https://korsigil.com';
const PREVIEW_URL = SCANNER_URL + '/api/preview-exposure';
const SCREEN_URL = SCANNER_URL + '/api/screen-candidate';
const AUDIT_URL = SCANNER_URL + '/api/audit';
const MCP_URL = SCANNER_URL + '/api/mcp';
const TERMS_URL = SCANNER_URL + '/terms';
const PRIVACY_URL = SCANNER_URL + '/privacy';
const OPTOUT_URL = SCANNER_URL + '/api/optout';
const BUSINESS_MAILING_ADDRESS = String(process.env.BUSINESS_MAILING_ADDRESS || 'KorSigil Compliance Infrastructure, Henderson, NV 89014').trim();

const MAX_EMAILS_PER_RUN = 12;
const SEARCH_PER_PAGE = 100;
const MAX_SEARCH_PAGES = 10;
const SEARCH_RESULT_CAP = 1000;
const LEVER_PAGE_SIZE = 100;
const MAX_LEVER_PAGES = 50;
const REQUEST_TIMEOUT_MS = 60000;
const GITHUB_MAX_ATTEMPTS = 8;
const GITHUB_BACKOFF_CAP_MS = 120000;
const SEARCH_PAUSE_MS = GITHUB_TOKEN ? 2200 : 6500;
const CODE_SEARCH_PAUSE_MS = 6500;
const BOARD_PAUSE_MS = 350;
const CONTACT_LOCALPARTS = ['people', 'talent', 'hr', 'legal', 'compliance'];
const BLOCKED_DOMAINS = new Set([
  'korsigil.com',
  'github.com',
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'careerpuck.com',
  'myworkdayjobs.com'
]);

const SEED_BOARDS = [
  { ats: 'Greenhouse', token: 'airbnb' },
  { ats: 'Greenhouse', token: 'stripe' },
  { ats: 'Greenhouse', token: 'discord' },
  { ats: 'Greenhouse', token: 'robinhood' },
  { ats: 'Greenhouse', token: 'coinbase' },
  { ats: 'Greenhouse', token: 'databricks' },
  { ats: 'Greenhouse', token: 'lyft' },
  { ats: 'Greenhouse', token: 'pinterest' },
  { ats: 'Greenhouse', token: 'reddit' },
  { ats: 'Greenhouse', token: 'dropbox' },
  { ats: 'Greenhouse', token: 'figma' },
  { ats: 'Greenhouse', token: 'cloudflare' },
  { ats: 'Lever', token: 'palantir' },
  { ats: 'Lever', token: 'spotify' },
  { ats: 'Lever', token: 'twitch' },
  { ats: 'Ashby', token: 'notion' },
  { ats: 'Ashby', token: 'linear' },
  { ats: 'Ashby', token: 'ramp' },
  { ats: 'Ashby', token: 'openai' }
];

const DISCOVERY_QUERIES = [
  '"boards.greenhouse.io" California hiring',
  '"boards.greenhouse.io" Colorado OR Denver hiring',
  '"jobs.lever.co" California hiring',
  '"jobs.lever.co" Colorado OR Denver hiring',
  '"jobs.ashbyhq.com" California hiring',
  '"jobs.ashbyhq.com" Colorado OR Denver hiring'
];

const CA_RE = /california|\bca\b|san francisco|los angeles|san diego|palo alto|san jose|oakland|sacramento|irvine|mountain view|sunnyvale|santa clara|menlo park|redwood city|south san francisco/i;
const CO_RE = /colorado|\bco\b|denver|boulder|aurora|fort collins|colorado springs/i;
const NON_US_RE = /germany|singapore|india|united kingdom|\buk\b|london|canada|toronto|ireland|japan|australia|france|netherlands|brazil|mexico/i;

const stats = {
  queries: 0,
  boards_seen: 0,
  ca_co_matches: 0,
  skipped_dedup: 0,
  skipped_optout: 0,
  skipped_no_channel: 0,
  emails_sent: 0,
  dry_run_matches: 0,
  search_pages: 0,
  github_retries: 0,
  errors: 0
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestJson({ hostname, path, method = 'GET', headers = {}, body }) {
  return new Promise((resolve) => {
    const req = https.request({ hostname, path, method, headers, timeout: REQUEST_TIMEOUT_MS }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let json = {};
        try { json = data ? JSON.parse(data) : {}; } catch { json = { raw: data }; }
        resolve({ status: res.statusCode || 0, headers: res.headers, json, raw: data });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 0, headers: {}, json: { message: 'request timeout' }, raw: '' });
    });
    req.on('error', (err) => resolve({ status: 0, headers: {}, json: { message: err.message }, raw: '' }));
    if (body) req.write(body);
    req.end();
  });
}

function githubMessage(res) {
  return String((res.json && res.json.message) || res.raw || '').toLowerCase();
}

function isGithubRateLimited(res) {
  if (res.status === 429 || res.status === 502 || res.status === 503) return true;
  if (res.status !== 403) return false;
  const remaining = String(res.headers['x-ratelimit-remaining'] || '');
  const message = githubMessage(res);
  return remaining === '0' || message.includes('rate limit') || message.includes('secondary rate') || message.includes('abuse');
}

function githubRetryDelayMs(res, attempt) {
  const retryAfter = Number(res.headers['retry-after']);
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(Math.ceil(retryAfter * 1000), GITHUB_BACKOFF_CAP_MS);
  }
  const reset = Number(res.headers['x-ratelimit-reset']);
  if (Number.isFinite(reset) && reset > 0) {
    const wait = (reset * 1000) - Date.now() + 250;
    if (wait > 0) return Math.min(wait, GITHUB_BACKOFF_CAP_MS);
  }
  const base = Math.min(1000 * (2 ** attempt), GITHUB_BACKOFF_CAP_MS);
  return base + Math.floor(Math.random() * 400);
}

async function github(path, { textMatch = false } = {}) {
  const headers = {
    'User-Agent': 'KorSigil-CACO-Buyer-Scanner',
    Accept: textMatch ? 'application/vnd.github.text-match+json' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;

  let last = { status: 0, headers: {}, json: {}, raw: '' };
  for (let attempt = 0; attempt < GITHUB_MAX_ATTEMPTS; attempt += 1) {
    last = await requestJson({ hostname: GH_HOST, path, headers });
    if (!isGithubRateLimited(last) && last.status !== 0) {
      if (last.status >= 400) {
        console.log(`[github ${last.status}] ${path} ${last.json.message || ''}`);
        stats.errors += 1;
      }
      return last;
    }
    const delay = githubRetryDelayMs(last, attempt);
    stats.github_retries += 1;
    console.log(`[github ${last.status || 'network'}] retry ${attempt + 1}/${GITHUB_MAX_ATTEMPTS} in ${delay}ms path=${path}`);
    await sleep(delay);
  }
  console.log(`[github ${last.status || 'network'}] retries exhausted path=${path}`);
  stats.errors += 1;
  return last;
}

function redisConfigured() {
  try {
    assertStoreConfig();
    return true;
  } catch (_) {
    return false;
  }
}

function domainKey(domain) {
  return String(domain || '').trim().toLowerCase().replace(/[^a-z0-9.-]+/g, '');
}

async function alreadySent(domain) {
  if (!redisConfigured()) return false;
  const data = await redis(['GET', `outreach:sent:${domainKey(domain)}`]);
  return Boolean(data.result);
}

async function markSent(domain, meta) {
  if (DRY_RUN || !redisConfigured()) return;
  await redis(['SET', `outreach:sent:${domainKey(domain)}`, JSON.stringify({
    at: new Date().toISOString(),
    ...meta
  })]);
}

function optoutKey(email) {
  return `optout:${String(email || '').trim().toLowerCase()}`;
}

async function isOptedOut(email) {
  if (!email || !redisConfigured()) return false;
  const data = await redis(['GET', optoutKey(email)]);
  return Boolean(data.result);
}

function boardId(ats, token) {
  return `${String(ats).toLowerCase()}:${String(token).toLowerCase()}`;
}

function extractBoards(text) {
  const found = [];
  const blob = String(text || '');
  const patterns = [
    { ats: 'Greenhouse', re: /(?:boards(?:-api)?\.greenhouse\.io\/(?:v1\/boards\/)?|job-boards\.greenhouse\.io\/)([a-z0-9_-]+)/gi },
    { ats: 'Lever', re: /(?:jobs|api)\.lever\.co\/(?:v0\/postings\/)?([a-z0-9_-]+)/gi },
    { ats: 'Ashby', re: /(?:jobs\.ashbyhq\.com|api\.ashbyhq\.com\/posting-api\/job-board)\/([a-z0-9_-]+)/gi }
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.re.exec(blob))) {
      const token = String(match[1] || '').toLowerCase();
      if (!token || ['embed', 'v1', 'v0', 'jobs', 'job', 'api'].includes(token)) continue;
      found.push({ ats: pattern.ats, token });
    }
  }
  return found;
}

function locationBlob(parts) {
  return parts.filter(Boolean).join(' | ');
}

function classifyLocation(text) {
  const blob = String(text || '');
  const ca = CA_RE.test(blob);
  const co = CO_RE.test(blob);
  if (!ca && !co && NON_US_RE.test(blob) && !/united states|\busa\b|\bus\b/i.test(blob)) {
    return { ca: false, co: false };
  }
  return { ca, co };
}

function domainFromUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    if (!host || BLOCKED_DOMAINS.has(host) || host.endsWith('.greenhouse.io') || host.endsWith('.lever.co') || host.endsWith('.ashbyhq.com')) {
      return '';
    }
    const parts = host.split('.');
    if (parts.length >= 2) return parts.slice(-2).join('.');
    return host;
  } catch (_) {
    return '';
  }
}

function inferDomain(token, urls) {
  const slug = String(token || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  const tokenDomain = slug ? `${slug}.com` : '';
  for (const url of urls) {
    let domain = domainFromUrl(url);
    if (!domain) continue;
    if (domain.startsWith('careers.') || domain.startsWith('jobs.')) domain = domain.split('.').slice(1).join('.');
    if (slug && domain.startsWith(slug) && domain !== tokenDomain) return tokenDomain;
    if (BLOCKED_DOMAINS.has(domain)) continue;
    if (slug && !domain.includes(slug) && tokenDomain) return tokenDomain;
    return domain;
  }
  return tokenDomain;
}

function displayCompany(name, token) {
  const raw = String(name || token || '').trim();
  if (!raw) return token;
  if (raw === raw.toLowerCase()) return raw.charAt(0).toUpperCase() + raw.slice(1);
  return raw;
}

function estimateHeadcount(openRoles) {
  const roles = Math.max(Number(openRoles) || 0, 1);
  return Math.min(Math.max(roles * 8, 25), 20000);
}

function exposureFor(headcount) {
  const estimated_headcount = Math.max(Number(headcount) || 1, 1);
  return {
    estimated_headcount,
    illustrative_benchmark_usd_per_employee: 1000,
    projected_statutory_exposure_usd: estimated_headcount * 1000
  };
}

async function fetchGreenhouseJobs(token) {
  const jobs = [];
  const seen = new Set();
  let total = 0;
  for (let page = 1; page <= 20; page += 1) {
    const jobsRes = await requestJson({
      hostname: 'boards-api.greenhouse.io',
      path: `/v1/boards/${encodeURIComponent(token)}/jobs?page=${page}&per_page=100`,
      headers: { Accept: 'application/json', 'User-Agent': 'KorSigil-CACO-Buyer-Scanner' }
    });
    if (jobsRes.status !== 200 || !Array.isArray(jobsRes.json.jobs)) {
      return page === 1 ? null : jobs;
    }
    total = Number(jobsRes.json.meta && jobsRes.json.meta.total) || total;
    let added = 0;
    for (const job of jobsRes.json.jobs) {
      const id = String(job.id || job.internal_job_id || job.absolute_url || '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      jobs.push(job);
      added += 1;
    }
    if (!added || jobsRes.json.jobs.length < 100 || (total && jobs.length >= total)) break;
    await sleep(BOARD_PAUSE_MS);
  }
  if (total && jobs.length < total) {
    console.log(`[greenhouse] ${token} collected ${jobs.length}/${total} jobs`);
  }
  return jobs;
}

async function fetchGreenhouse(token) {
  const jobs = await fetchGreenhouseJobs(token);
  if (!jobs) return null;
  const boardRes = await requestJson({
    hostname: 'boards-api.greenhouse.io',
    path: `/v1/boards/${encodeURIComponent(token)}`,
    headers: { Accept: 'application/json', 'User-Agent': 'KorSigil-CACO-Buyer-Scanner' }
  });
  const urls = jobs.map((job) => job.absolute_url).filter(Boolean);
  let ca = 0;
  let co = 0;
  for (const job of jobs) {
    const loc = classifyLocation(locationBlob([job.location && job.location.name, job.company_name]));
    if (loc.ca) ca += 1;
    if (loc.co) co += 1;
  }
  return {
    ats: 'Greenhouse',
    token,
    company: (boardRes.json && boardRes.json.name) || (jobs[0] && jobs[0].company_name) || token,
    domain: inferDomain(token, urls),
    open_roles: jobs.length,
    ca_roles: ca,
    co_roles: co
  };
}

async function fetchLeverPage(hostname, token, skip) {
  return requestJson({
    hostname,
    path: `/v0/postings/${encodeURIComponent(token)}?mode=json&skip=${skip}&limit=${LEVER_PAGE_SIZE}`,
    headers: { Accept: 'application/json', 'User-Agent': 'KorSigil-CACO-Buyer-Scanner' }
  });
}

async function fetchLever(token) {
  const jobs = [];
  const seen = new Set();
  let hostname = 'api.lever.co';
  for (let page = 0; page < MAX_LEVER_PAGES; page += 1) {
    const skip = page * LEVER_PAGE_SIZE;
    let res = await fetchLeverPage(hostname, token, skip);
    if (page === 0 && (res.status !== 200 || !Array.isArray(res.json))) {
      hostname = 'api.eu.lever.co';
      res = await fetchLeverPage(hostname, token, skip);
    }
    if (res.status !== 200 || !Array.isArray(res.json)) {
      return page === 0 ? null : summarizeLever(token, jobs);
    }
    let added = 0;
    for (const job of res.json) {
      const id = String(job.id || job.hostedUrl || '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      jobs.push(job);
      added += 1;
    }
    if (!added || res.json.length < LEVER_PAGE_SIZE) break;
    await sleep(BOARD_PAUSE_MS);
  }
  return summarizeLever(token, jobs);
}

function summarizeLever(token, jobs) {
  const urls = jobs.map((job) => job.hostedUrl || job.applyUrl).filter(Boolean);
  let ca = 0;
  let co = 0;
  for (const job of jobs) {
    const locations = [job.categories && job.categories.location, ...((job.categories && job.categories.allLocations) || []), job.country];
    const loc = classifyLocation(locationBlob(locations));
    if (loc.ca) ca += 1;
    if (loc.co) co += 1;
  }
  return {
    ats: 'Lever',
    token,
    company: displayCompany(token, token),
    domain: inferDomain(token, urls),
    open_roles: jobs.length,
    ca_roles: ca,
    co_roles: co
  };
}

async function fetchAshby(token) {
  const jobs = [];
  const seen = new Set();
  let cursor = '';
  for (let page = 0; page < 20; page += 1) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const res = await requestJson({
      hostname: 'api.ashbyhq.com',
      path: `/posting-api/job-board/${encodeURIComponent(token)}${query}`,
      headers: { Accept: 'application/json', 'User-Agent': 'KorSigil-CACO-Buyer-Scanner' }
    });
    if (res.status !== 200 || !Array.isArray(res.json.jobs)) {
      return page === 0 ? null : summarizeAshby(token, jobs);
    }
    let added = 0;
    for (const job of res.json.jobs.filter((item) => item.isListed !== false)) {
      const id = String(job.id || job.jobUrl || job.applyUrl || '');
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      jobs.push(job);
      added += 1;
    }
    const next = res.json.nextCursor || res.json.next_cursor || '';
    const more = Boolean(res.json.moreDataAvailable || res.json.more_data_available);
    if (!more || !next || next === cursor || !added) break;
    cursor = next;
    await sleep(BOARD_PAUSE_MS);
  }
  return summarizeAshby(token, jobs);
}

function summarizeAshby(token, jobs) {
  const urls = jobs.map((job) => job.jobUrl || job.applyUrl).filter(Boolean);
  let ca = 0;
  let co = 0;
  for (const job of jobs) {
    const address = job.address && job.address.postalAddress ? job.address.postalAddress : {};
    const secondary = (job.secondaryLocations || []).map((item) => item.location || item).join(' ');
    const loc = classifyLocation(locationBlob([
      job.location,
      address.addressRegion,
      address.addressLocality,
      address.addressCountry,
      secondary
    ]));
    if (loc.ca) ca += 1;
    if (loc.co) co += 1;
  }
  return {
    ats: 'Ashby',
    token,
    company: displayCompany(token, token),
    domain: inferDomain(token, urls),
    open_roles: jobs.length,
    ca_roles: ca,
    co_roles: co
  };
}

async function fetchBoard(board) {
  if (board.ats === 'Greenhouse') return fetchGreenhouse(board.token);
  if (board.ats === 'Lever') return fetchLever(board.token);
  if (board.ats === 'Ashby') return fetchAshby(board.token);
  return null;
}

function collectSearchText(item) {
  const fragments = (item.text_matches || []).map((match) => match.fragment).filter(Boolean);
  return [
    item.html_url,
    item.path,
    item.description,
    item.homepage,
    item.repository && item.repository.description,
    item.repository && item.repository.homepage,
    item.repository && item.repository.html_url,
    ...fragments
  ].join(' ');
}

async function githubSearchPages(kind, query) {
  const items = [];
  for (let page = 1; page <= MAX_SEARCH_PAGES; page += 1) {
    stats.queries += 1;
    stats.search_pages += 1;
    const path = kind === 'code'
      ? `/search/code?q=${encodeURIComponent(query)}&per_page=${SEARCH_PER_PAGE}&page=${page}`
      : `/search/repositories?q=${encodeURIComponent(query)}&sort=updated&order=desc&per_page=${SEARCH_PER_PAGE}&page=${page}`;
    const res = await github(path, { textMatch: true });
    const pageItems = Array.isArray(res.json.items) ? res.json.items : [];
    items.push(...pageItems);
    const totalCount = Number(res.json.total_count);
    const total = Number.isFinite(totalCount) ? Math.min(totalCount, SEARCH_RESULT_CAP) : 0;
    console.log(`[github ${kind}] status=${res.status} query=${query} page=${page} items=${pageItems.length} collected=${items.length} total=${Number.isFinite(totalCount) ? total : 'n/a'}`);
    if (!pageItems.length || pageItems.length < SEARCH_PER_PAGE || (Number.isFinite(totalCount) && items.length >= total) || items.length >= SEARCH_RESULT_CAP) {
      break;
    }
    await sleep(kind === 'code' ? CODE_SEARCH_PAUSE_MS : SEARCH_PAUSE_MS);
  }
  return items;
}

async function discoverBoards() {
  const found = new Map();
  for (const seed of SEED_BOARDS) found.set(boardId(seed.ats, seed.token), seed);

  for (const query of DISCOVERY_QUERIES) {
    const repos = await githubSearchPages('repositories', query);
    for (const repo of repos) {
      for (const board of extractBoards(collectSearchText(repo))) {
        found.set(boardId(board.ats, board.token), board);
      }
    }
    await sleep(SEARCH_PAUSE_MS);

    if (GITHUB_TOKEN) {
      const code = await githubSearchPages('code', query);
      for (const item of code) {
        for (const board of extractBoards(collectSearchText(item))) {
          found.set(boardId(board.ats, board.token), board);
        }
      }
      await sleep(CODE_SEARCH_PAUSE_MS);
    }
  }
  stats.boards_seen = found.size;
  return [...found.values()];
}

function footprintLabel(target) {
  const parts = [];
  if (target.ca_roles) parts.push(`${target.ca_roles} California`);
  if (target.co_roles) parts.push(`${target.co_roles} Colorado`);
  return parts.join(' and ') || 'CA/CO';
}

function outreachText(target) {
  const exposure = exposureFor(target.estimated_headcount);
  return [
    `KorSigil 2027 hiring-compliance alert for ${target.company}`,
    '',
    `${target.company} is actively hiring on ${target.ats} with ${target.open_roles} live open roles, including ${footprintLabel(target)} roles.`,
    `Estimated headcount basis: ${exposure.estimated_headcount} (derived from live CA/CO hiring footprint).`,
    `Illustrative statutory exposure benchmark of $1,000 per employee under 2027 AI hiring enforcement frameworks.`,
    `Projected illustrative CA/CO exposure: $${exposure.projected_statutory_exposure_usd.toLocaleString()}.`,
    '',
    `Run a free statutory exposure check: ${SCANNER_URL}`,
    `Free preview API: POST ${PREVIEW_URL}`,
    '',
    'Paid options after the free preview:',
    `- $9 instant candidate screen: POST ${SCREEN_URL}`,
    `- $497 full audit: POST ${AUDIT_URL} or MCP ${MCP_URL}`,
    '',
    'This is a commercial message from KorSigil. Technical compliance automation tool only; not legal advice.',
    `Terms: ${TERMS_URL}`,
    `Privacy: ${PRIVACY_URL}`,
    `Mailing address: ${BUSINESS_MAILING_ADDRESS}`,
    `To opt out of future KorSigil outreach, reply UNSUBSCRIBE or visit ${OPTOUT_URL}?email=${encodeURIComponent(target.email || '')}`
  ].join('\n');
}

function outreachHtml(target) {
  const text = outreachText(target).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  return `<pre style="font-family:ui-monospace,Consolas,monospace;white-space:pre-wrap">${text}</pre>`;
}

async function pickContact(domain) {
  for (const local of CONTACT_LOCALPARTS) {
    const email = `${local}@${domain}`;
    if (await isOptedOut(email)) {
      console.log(`[optout] ${email}`);
      stats.skipped_optout += 1;
      continue;
    }
    return email;
  }
  return '';
}

async function sendEmail(target) {
  const exposure = exposureFor(target.estimated_headcount);
  const subject = `KorSigil: ${target.company} ${target.ats} CA/CO hiring exposure check (illustrative $${exposure.projected_statutory_exposure_usd.toLocaleString()})`;
  if (DRY_RUN) {
    console.log(`[dry-run] email ${target.email} domain=${target.domain} ats=${target.ats}`);
    console.log(outreachText(target));
    stats.dry_run_matches += 1;
    return true;
  }
  const payload = JSON.stringify({
    from: `KorSigil Regulatory Telemetry <${SENDER_EMAIL}>`,
    to: [target.email],
    subject,
    html: outreachHtml(target),
    text: outreachText(target),
    headers: {
      'List-Unsubscribe': `<${OPTOUT_URL}?email=${encodeURIComponent(target.email)}>`
    }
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
  console.log(`[email ${res.status}] ${target.email} ${target.domain}`);
  stats.emails_sent += 1;
  return true;
}

async function run() {
  console.log(`[${new Date().toISOString()}] KorSigil CA/CO HR and ATS buyer scanner`);
  console.log(`dry-run=${DRY_RUN}`);
  console.log(`secrets: gh_pat=${Boolean(String(process.env.GH_PAT || process.env.GITHUB_PAT || '').trim())} github_token=${Boolean(GITHUB_TOKEN)} resend=${Boolean(RESEND_KEY)} redis=${redisConfigured()}`);
  console.log(`Preview: ${SCANNER_URL}`);

  if (!DRY_RUN && !RESEND_KEY) {
    throw new Error('RESEND_API_KEY is missing. Set the secret or run with --dry-run.');
  }
  if (!DRY_RUN && !redisConfigured()) {
    throw new Error('Upstash Redis is required for live runs so outreach:sent:<domain> can prevent duplicate contact.');
  }
  if (DRY_RUN && !redisConfigured()) {
    console.log('Redis is unset. Dry-run will continue without outreach:sent lookups.');
  }

  const boards = await discoverBoards();
  const matches = [];
  for (const board of boards) {
    const live = await fetchBoard(board);
    await sleep(BOARD_PAUSE_MS);
    if (!live) continue;
    const caCoRoles = live.ca_roles + live.co_roles;
    if (caCoRoles < 1) continue;
    if (!live.domain || BLOCKED_DOMAINS.has(live.domain)) continue;
    live.ca_co_roles = caCoRoles;
    live.estimated_headcount = estimateHeadcount(caCoRoles);
    live.projected_statutory_exposure_usd = live.estimated_headcount * 1000;
    matches.push(live);
  }
  matches.sort((a, b) => b.ca_co_roles - a.ca_co_roles);
  stats.ca_co_matches = matches.length;
  console.log(`CA/CO hiring companies: ${matches.length}`);
  for (const match of matches) {
    console.log(`Match: ${match.company} ats=${match.ats} domain=${match.domain} open_roles=${match.open_roles} ca=${match.ca_roles} co=${match.co_roles} estimated_headcount=${match.estimated_headcount} exposure=$${match.projected_statutory_exposure_usd}`);
  }

  for (const match of matches) {
    if (!DRY_RUN && stats.emails_sent >= MAX_EMAILS_PER_RUN) {
      console.log(`[cap] live outreach paused after ${MAX_EMAILS_PER_RUN} emails; remaining matches stay queued for later runs`);
      break;
    }
    if (await alreadySent(match.domain)) {
      console.log(`[dedup] ${match.domain}`);
      stats.skipped_dedup += 1;
      continue;
    }
    const email = await pickContact(match.domain);
    if (!email) {
      console.log(`[skip] ${match.domain} has no available People/Talent/Compliance contact`);
      stats.skipped_no_channel += 1;
      continue;
    }
    const target = { ...match, email };
    console.log(`Outreach: ${target.company} ats=${target.ats} domain=${target.domain} email=${target.email}`);
    const contacted = await sendEmail(target);
    if (!contacted) continue;
    await markSent(match.domain, {
      company: match.company,
      ats: match.ats,
      email,
      ca_roles: match.ca_roles,
      co_roles: match.co_roles,
      estimated_headcount: match.estimated_headcount
    });
  }

  console.log('Scan stats', JSON.stringify(stats));
}

run().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
