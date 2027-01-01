const JURISDICTIONS = ['CA', 'CO', 'NYC', 'IL', 'EU', 'MULTI'];
const SUPPORTED_CODES = ['CA', 'CO', 'NYC', 'IL', 'EU'];

const STATUTES = {
  CA: 'California CCPA ADMT + SB 464',
  CO: 'Colorado AI Act (SB 24-205)',
  NYC: 'NYC Local Law 144 AEDT',
  IL: 'Illinois AI Video Interview Act (820 ILCS 42) & HB 3773',
  EU: 'EU AI Act Annex III',
  MULTI: 'CA CCPA ADMT + SB 464, Colorado AI Act SB 24-205, NYC Local Law 144, Illinois 820 ILCS 42 / HB 3773, and EU AI Act Annex III'
};

// Location tokens already used by scripts/nightly-scanner.js for CA/CO hiring pages.
const CA_RE = /california|\bca\b|san francisco|los angeles|san diego|palo alto|san jose|oakland|sacramento|irvine|mountain view|sunnyvale|santa clara|menlo park|redwood city|south san francisco/i;
const CO_RE = /colorado|\bco\b|denver|boulder|aurora|fort collins|colorado springs/i;
const NYC_RE = /new york city|\bnyc\b|new york|\bny\b/i;
const IL_RE = /illinois|\bil\b/i;
const EU_RE = /european union|eu ai act|\beu\b/i;
// EU member-state names already listed in the scanner NON_US_RE.
const EU_MEMBER_RE = /germany|ireland|france|netherlands/i;
const NON_US_RE = /germany|singapore|india|united kingdom|\buk\b|london|canada|toronto|ireland|japan|australia|france|netherlands|brazil|mexico/i;

const LOCATION_FIELDS = [
  'location',
  'locations',
  'hiring_location',
  'hiring_locations',
  'employee_location',
  'employee_locations'
];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function asTextList(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) {
    return value.flatMap((item) => asTextList(item));
  }
  return String(value)
    .split(/[,|;]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 50);
}

function aliasCode(value) {
  const raw = String(value || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw === 'NY' || raw === 'NEW YORK' || raw === 'NEW YORK CITY' || raw === 'NYC') return 'NYC';
  if (raw === 'CALIFORNIA') return 'CA';
  if (raw === 'COLORADO') return 'CO';
  if (raw === 'ILLINOIS') return 'IL';
  if (raw === 'EUROPEAN UNION' || raw === 'EU AI ACT') return 'EU';
  if (JURISDICTIONS.includes(raw)) return raw;
  return '';
}

function matchLocationCodes(text) {
  const blob = String(text || '').trim();
  if (!blob) return [];
  const alias = aliasCode(blob);
  if (alias === 'MULTI') return [...SUPPORTED_CODES];
  if (alias) return [alias];

  const matched = [];
  if (CA_RE.test(blob)) matched.push('CA');
  if (CO_RE.test(blob)) matched.push('CO');
  if (NYC_RE.test(blob)) matched.push('NYC');
  if (IL_RE.test(blob)) matched.push('IL');
  if (EU_RE.test(blob) || EU_MEMBER_RE.test(blob)) matched.push('EU');
  if (!matched.length && NON_US_RE.test(blob) && !/united states|\busa\b|\bus\b/i.test(blob)) {
    return [];
  }
  return matched;
}

function uniqueCodes(codes) {
  const seen = new Set();
  const out = [];
  for (const code of codes) {
    if (!SUPPORTED_CODES.includes(code) || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

function collectSignals(body) {
  const input = body && typeof body === 'object' ? body : {};
  const signals = [];
  const stateProvided = Object.prototype.hasOwnProperty.call(input, 'state')
    || Object.prototype.hasOwnProperty.call(input, 'jurisdiction');
  const stateRaw = input.state != null && String(input.state).trim() !== ''
    ? input.state
    : (input.jurisdiction != null && String(input.jurisdiction).trim() !== '' ? input.jurisdiction : '');

  if (stateRaw !== '') {
    const values = asTextList(stateRaw);
    for (const value of values.length ? values : [String(stateRaw).trim()]) {
      signals.push({
        field: input.state != null && String(input.state).trim() !== '' ? 'state' : 'jurisdiction',
        value,
        matched_codes: matchLocationCodes(value)
      });
    }
  }

  for (const field of LOCATION_FIELDS) {
    for (const value of asTextList(input[field])) {
      signals.push({
        field,
        value,
        matched_codes: matchLocationCodes(value)
      });
    }
  }

  return { signals, stateProvided, stateRaw: String(stateRaw || '').trim() };
}

function determineJurisdiction(body) {
  const { signals, stateProvided, stateRaw } = collectSignals(body);
  const matched = uniqueCodes(signals.flatMap((signal) => signal.matched_codes));
  const unmatched = signals.filter((signal) => !signal.matched_codes.length).map((signal) => ({
    field: signal.field,
    value: signal.value
  }));

  let code = 'CA';
  let source = 'default';
  let supported = true;

  if (matched.length > 1) {
    code = 'MULTI';
    source = signals.some((signal) => LOCATION_FIELDS.includes(signal.field)) && stateProvided
      ? 'mixed'
      : (signals.some((signal) => LOCATION_FIELDS.includes(signal.field)) ? 'location_signals' : 'caller_state');
  } else if (matched.length === 1) {
    code = matched[0];
    const fromLocation = signals.some((signal) => LOCATION_FIELDS.includes(signal.field) && signal.matched_codes.includes(code));
    const fromState = signals.some((signal) => (signal.field === 'state' || signal.field === 'jurisdiction') && signal.matched_codes.includes(code));
    if (fromLocation && fromState) source = 'mixed';
    else if (fromLocation) source = 'location_signals';
    else source = 'caller_state';
  } else if ((stateProvided && stateRaw) || signals.length) {
    const raw = stateRaw || (unmatched[0] && unmatched[0].value) || '';
    code = String(raw).toUpperCase().slice(0, 16) || 'UNKNOWN';
    source = 'unsupported';
    supported = false;
  } else {
    code = 'CA';
    source = 'default';
  }

  const applicable = code === 'MULTI' ? [...SUPPORTED_CODES] : (supported ? [code] : []);

  return {
    code,
    supported,
    statute: supported ? STATUTES[code] : null,
    source,
    input_state: stateRaw || null,
    signals: signals.map((signal) => ({
      field: signal.field,
      value: signal.value,
      matched_codes: signal.matched_codes
    })),
    unmatched_signals: unmatched,
    applicable_jurisdictions: applicable,
    fallback_applied: false,
    supported_jurisdictions: [...JURISDICTIONS]
  };
}

function normalizeState(value) {
  const determined = determineJurisdiction({ state: value == null || String(value).trim() === '' ? 'CA' : value });
  if (determined.supported) return determined.code;
  const raw = String(value || 'CA').trim().toUpperCase();
  return raw.slice(0, 16) || 'CA';
}

function noticeWrap(record, title, body) {
  return `<div data-korsigil-receipt="${escapeHtml(record.receipt_id)}" data-sha256="${escapeHtml(record.sha256)}" data-jurisdiction="${escapeHtml(record.state)}" class="korsigil-statutory-notice"><strong>${escapeHtml(title)}</strong> ${body} Verified by KorSigil (<a href="https://korsigil.com/api/verify?id=${encodeURIComponent(record.receipt_id)}">${escapeHtml(record.receipt_id)}</a>).</div>`;
}

function noticesFor(record) {
  const company = escapeHtml(record.company);
  const ats = escapeHtml(record.ats);
  const verify = `https://korsigil.com/api/verify?id=${encodeURIComponent(record.receipt_id)}`;
  const catalog = {
    CA: {
      statute: STATUTES.CA,
      html: noticeWrap(record, 'California CCPA ADMT Pre-Use Notice:', `${company} uses automated decision-making technology in ${ats}. Under California CCPA ADMT rules effective January 1, 2027, applicants may opt out of automated profiling and request human review. SB 464 demographic isolation strips race, gender, age, salary history, and disability before scoring.`)
    },
    CO: {
      statute: STATUTES.CO,
      html: noticeWrap(record, 'Colorado AI Act High-Risk Disclosure:', `${company} uses a high-risk algorithmic employment system in ${ats}. Under Colorado SB 24-205, applicants receive notice of algorithmic discrimination risk, the right to an explanation, and the right to human review.`)
    },
    NYC: {
      statute: STATUTES.NYC,
      html: noticeWrap(record, 'NYC Local Law 144 AEDT Notice:', `${company} uses an automated employment decision tool in ${ats}. Under NYC Local Law 144, candidates receive AEDT notice, bias-audit availability, and instructions to request an alternative process.`)
    },
    IL: {
      statute: STATUTES.IL,
      html: noticeWrap(record, 'Illinois AI Employment Notice:', `${company} may use AI analysis of video interviews and employment decisions in ${ats}. Under 820 ILCS 42 and HB 3773, applicants receive notice of AI use, consent rights, and an explanation of how the system works.`)
    },
    EU: {
      statute: STATUTES.EU,
      html: noticeWrap(record, 'EU AI Act Annex III Recruitment Attestation:', `${company} operates a high-risk recruitment AI system in ${ats}. Under the EU AI Act Annex III, candidates receive transparency notice, human oversight rights, and information about the system's intended purpose.`)
    }
  };

  const selected = record.state === 'MULTI' ? ['CA', 'CO', 'NYC', 'IL', 'EU'] : (catalog[record.state] ? [record.state] : []);
  const statutory_notices = {};
  for (const code of selected) statutory_notices[code] = catalog[code];

  const combined = selected.map((code) => catalog[code].html).join('');
  const firewall_rules = {
    strip_fields: ['race', 'gender', 'age', 'salary_history', 'disability'],
    jurisdictions: selected,
    isolation: 'SB 464 demographic isolation applies before ATS scoring in every supported jurisdiction.'
  };

  return {
    statutory_notices,
    firewall_rules,
    admt_2027_pre_use_notice_html: combined,
    public_verification_url: verify
  };
}

function verifiedBadgeHtml(receiptId) {
  return `<a href="https://korsigil.com/api/verify?id=${encodeURIComponent(receiptId)}">Verified by KorSigil 2027 ADMT & SB 464 Compliant</a>`;
}

module.exports = {
  JURISDICTIONS,
  SUPPORTED_CODES,
  STATUTES,
  CA_RE,
  CO_RE,
  normalizeState,
  determineJurisdiction,
  noticesFor,
  verifiedBadgeHtml
};
