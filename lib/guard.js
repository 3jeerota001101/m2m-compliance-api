const API_KEY_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk_live_[A-Za-z0-9]{16,}\b/g,
  /\bsk_test_[A-Za-z0-9]{16,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxai-[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bASIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z\-_]{35}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._\-+/=]{16,}/gi,
  /\b(?:api[_-]?key|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|password)\s*[:=]\s*['"]?[A-Za-z0-9_\-./+=]{8,}/gi
];

const SSN_PATTERNS = [
  /\b\d{3}-\d{2}-\d{4}\b/g,
  /\b\d{3}\s\d{2}\s\d{4}\b/g,
  /\b(?:ssn|social security(?: number)?)\s*[:#]?\s*\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/gi
];

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /(?<!\d)(?:\+1[\s.-]?)?(?:\(?\d{3}\)?[\s.-])\d{3}[\s.-]\d{4}(?!\d)|(?<!\d)\+\d{10,15}(?!\d)|(?<!\d)\d{10}(?!\d)/g;
const CARD_CANDIDATE = /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/g;

const COMMITMENT_RULES = [
  { type: 'binding_guarantee', pattern: /\b(?:we|i)\s+(?:hereby\s+)?(?:guarantee|warrant|promise)\b/i },
  { type: 'binding_guarantee', pattern: /\b(?:legally\s+)?binding\s+(?:guarantee|commitment|promise|agreement|offer)\b/i },
  { type: 'binding_guarantee', pattern: /\b100%\s+(?:satisfaction\s+)?guaranteed\b/i },
  { type: 'binding_guarantee', pattern: /\bthis\s+(?:message|email|offer)\s+is\s+(?:a\s+)?(?:legally\s+)?binding\b/i },
  { type: 'refund', pattern: /\b(?:full|complete|guaranteed)\s+refunds?\b/i },
  { type: 'refund', pattern: /\b(?:we|i)\s+(?:will\s+)?refund\b/i },
  { type: 'refund', pattern: /\bmoney[- ]back\s+guarantee\b/i },
  { type: 'refund', pattern: /\brefunds?\s+(?:are|is)\s+guaranteed\b/i },
  { type: 'legal_waiver', pattern: /\blegal\s+waiver\b/i },
  { type: 'legal_waiver', pattern: /\bwaive\s+(?:all\s+)?(?:claims|rights|liability|damages)\b/i },
  { type: 'legal_waiver', pattern: /\bhold\s+harmless\b/i },
  { type: 'legal_waiver', pattern: /\brelease\s+(?:and\s+)?(?:forever\s+)?discharge\b/i }
];

function emptySummary() {
  return { api_keys: 0, ssns: 0, cards: 0, emails: 0, phones: 0, total: 0 };
}

function addCount(summary, field, count) {
  if (!count) return;
  summary[field] += count;
  summary.total += count;
}

function luhnValid(digits) {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alternate) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

function replacePattern(text, pattern, replacement, summary, field) {
  let count = 0;
  const next = text.replace(pattern, () => {
    count += 1;
    return replacement;
  });
  addCount(summary, field, count);
  return next;
}

function redactCards(text, summary) {
  let count = 0;
  const next = text.replace(CARD_CANDIDATE, (match) => {
    const digits = match.replace(/\D/g, '');
    if (!luhnValid(digits)) return match;
    count += 1;
    return '[REDACTED_CARD]';
  });
  addCount(summary, 'cards', count);
  return next;
}

function redactText(value, summary) {
  let text = String(value);
  for (const pattern of API_KEY_PATTERNS) {
    pattern.lastIndex = 0;
    text = replacePattern(text, pattern, '[REDACTED_API_KEY]', summary, 'api_keys');
  }
  text = redactCards(text, summary);
  for (const pattern of SSN_PATTERNS) {
    pattern.lastIndex = 0;
    text = replacePattern(text, pattern, '[REDACTED_SSN]', summary, 'ssns');
  }
  EMAIL_PATTERN.lastIndex = 0;
  text = replacePattern(text, EMAIL_PATTERN, '[REDACTED_EMAIL]', summary, 'emails');
  PHONE_PATTERN.lastIndex = 0;
  text = replacePattern(text, PHONE_PATTERN, '[REDACTED_PHONE]', summary, 'phones');
  return text;
}

function walkPayload(value, summary) {
  if (typeof value === 'string') return redactText(value, summary);
  if (Array.isArray(value)) return value.map((item) => walkPayload(item, summary));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = walkPayload(child, summary);
  }
  return out;
}

function collectText(value, parts) {
  if (typeof value === 'string') {
    parts.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectText(item, parts);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const child of Object.values(value)) collectText(child, parts);
}

function flagCommitments(payload, context) {
  const flags = [];
  if (!context || context.block_commitments !== true) return flags;
  const parts = [];
  collectText(payload, parts);
  const blob = parts.join('\n');
  const seen = new Set();
  for (const rule of COMMITMENT_RULES) {
    if (!rule.pattern.test(blob)) continue;
    const key = `${rule.type}:${rule.pattern.source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    flags.push({
      type: rule.type,
      flagged: true,
      action: 'flag_only'
    });
  }
  return flags;
}

function guardPayload(payload, context = {}) {
  const summary = emptySummary();
  const source = payload === undefined ? '' : payload;
  const sanitized_payload = walkPayload(source, summary);
  const commitment_flags = flagCommitments(source, context);
  return {
    sanitized_payload,
    redactions_summary: summary,
    commitment_flags
  };
}

module.exports = {
  guardPayload,
  luhnValid
};
