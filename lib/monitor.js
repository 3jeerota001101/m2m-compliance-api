const { redis } = require('./kv');

const EVENT_LIMIT = 200;
const RECENT_LIMIT = 50;

const KINDS = [
  { id: 'discovery_llms', group: 'discovery', label: 'llms.txt' },
  { id: 'discovery_ai_catalog', group: 'discovery', label: 'AI catalog' },
  { id: 'discovery_ai_plugin', group: 'discovery', label: 'AI plugin' },
  { id: 'discovery_manifest', group: 'discovery', label: 'OpenAPI manifest' },
  { id: 'discovery_mcp_get', group: 'discovery', label: 'MCP GET' },
  { id: 'discovery_mcp_sse', group: 'discovery', label: 'MCP SSE' },
  { id: 'discovery_server_card', group: 'discovery', label: 'MCP server card' },
  { id: 'preview', group: 'preview', label: 'Free preview' },
  { id: 'challenge_screen', group: 'challenge', label: 'Unpaid screen 402' },
  { id: 'challenge_audit', group: 'challenge', label: 'Unpaid audit 402' },
  { id: 'settlement_screen', group: 'settlement', label: 'Paid screen' },
  { id: 'settlement_audit', group: 'settlement', label: 'Paid audit' },
  { id: 'verify', group: 'verify', label: 'Verify lookup' }
];

const KIND_IDS = new Set(KINDS.map((kind) => kind.id));

const FORBIDDEN_EVENT_KEYS = [
  'candidate_record',
  'candidate',
  'sanitized',
  'sanitized_candidate_payload',
  'name',
  'race',
  'gender',
  'age',
  'disability',
  'salary_history',
  'company',
  'api_key',
  'payment_proof',
  'payment_session_id',
  'stripe_payment_intent',
  'authorization',
  'ip',
  'email'
];

function countKey(kind) {
  return `monitor:count:${kind}`;
}

function clip(value, max) {
  return String(value == null ? '' : value).replace(/[\r\n\t]/g, ' ').trim().slice(0, max);
}

function safeUserAgent(req) {
  const raw = clip(req && req.headers && req.headers['user-agent'], 120);
  if (!raw) return '';
  if (/sk_live_|Bearer\s+\S+|pi_[A-Za-z0-9]+|cs_(live|test)_/i.test(raw)) return '';
  return raw;
}

function buildEvent(kind, req, status) {
  if (!KIND_IDS.has(kind)) {
    const err = new Error('MONITOR_KIND_INVALID');
    err.code = 'MONITOR_KIND_INVALID';
    throw err;
  }
  const event = {
    ts: new Date().toISOString(),
    kind,
    method: clip(req && req.method, 8).toUpperCase() || 'GET',
    path: clip((req && (req.url || req.path)) || '', 80).split('?')[0] || '',
    status: Number(status) || 0,
    ua: safeUserAgent(req)
  };
  assertSafeEvent(event);
  return event;
}

function assertSafeEvent(event) {
  const blob = JSON.stringify(event || {});
  for (const key of FORBIDDEN_EVENT_KEYS) {
    if (event && Object.prototype.hasOwnProperty.call(event, key)) {
      const err = new Error('MONITOR_PII_BLOCKED');
      err.code = 'MONITOR_PII_BLOCKED';
      throw err;
    }
  }
  if (/"candidate_record"|"sanitized_candidate_payload"|"payment_proof"|"sk_live_"/i.test(blob)) {
    const err = new Error('MONITOR_PII_BLOCKED');
    err.code = 'MONITOR_PII_BLOCKED';
    throw err;
  }
  return event;
}

async function record(kind, req, status) {
  try {
    const event = buildEvent(kind, req, status);
    await redis([
      ['INCR', countKey(kind)],
      ['LPUSH', 'monitor:events', JSON.stringify(event)],
      ['LTRIM', 'monitor:events', '0', String(EVENT_LIMIT - 1)],
      ['SET', `monitor:last:${kind}`, event.ts]
    ]);
    return event;
  } catch (_) {
    return null;
  }
}

function parseCount(row) {
  const value = row && (row.result != null ? row.result : row);
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

async function snapshot() {
  const commands = KINDS.map((kind) => ['GET', countKey(kind)]);
  commands.push(['LRANGE', 'monitor:events', '0', String(RECENT_LIMIT - 1)]);
  const rows = await redis(commands);
  const list = Array.isArray(rows) ? rows : [rows];
  const counts = {};
  KINDS.forEach((kind, index) => {
    counts[kind.id] = parseCount(list[index]);
  });
  const rawEvents = (list[KINDS.length] && list[KINDS.length].result) || [];
  const events = [];
  for (const item of rawEvents) {
    try {
      const parsed = typeof item === 'string' ? JSON.parse(item) : item;
      events.push(assertSafeEvent({
        ts: clip(parsed.ts, 40),
        kind: KIND_IDS.has(parsed.kind) ? parsed.kind : 'unknown',
        method: clip(parsed.method, 8),
        path: clip(parsed.path, 80),
        status: Number(parsed.status) || 0,
        ua: clip(parsed.ua, 120)
      }));
    } catch (_) {
      // Skip a corrupt or unsafe row rather than showing it.
    }
  }
  return { counts, events, kinds: KINDS };
}

function funnel(counts) {
  const discovery = KINDS.filter((kind) => kind.group === 'discovery')
    .reduce((sum, kind) => sum + (counts[kind.id] || 0), 0);
  const preview = counts.preview || 0;
  const challenges = (counts.challenge_screen || 0) + (counts.challenge_audit || 0);
  const settlements = (counts.settlement_screen || 0) + (counts.settlement_audit || 0);
  const notes = [];
  if (discovery === 0) {
    notes.push('No discovery fetches yet. Machines have not pulled llms.txt, catalogs, the manifest, MCP, or the server card.');
  } else if (preview === 0) {
    notes.push('Discovery is happening, but no free preview calls. The first paid step after discovery is not being taken.');
  }
  if (preview > 0 && challenges === 0) {
    notes.push('Free previews are landing, but unpaid 402 challenges are still at zero. Callers are not reaching screen or audit.');
  }
  if (challenges > 0 && settlements === 0) {
    notes.push('Unpaid 402 challenges are landing, but no paid screen or audit settlement is recorded. Payment retry is the drop-off.');
  }
  if (settlements > 0 && (counts.verify || 0) === 0) {
    notes.push('Paid settlements exist, but no verify lookups are recorded yet.');
  }
  if (notes.length === 0) {
    notes.push('Discovery, preview, challenges, settlements, and verify lookups are all present. Watch the recent events for the next drop-off.');
  }
  return { discovery, preview, challenges, settlements, notes };
}

module.exports = {
  KINDS,
  KIND_IDS,
  EVENT_LIMIT,
  RECENT_LIMIT,
  FORBIDDEN_EVENT_KEYS,
  buildEvent,
  assertSafeEvent,
  record,
  snapshot,
  funnel
};
