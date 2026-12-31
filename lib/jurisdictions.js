const JURISDICTIONS = ['CA', 'CO', 'NYC', 'IL', 'EU', 'MULTI'];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function normalizeState(value) {
  const raw = String(value || 'CA').trim().toUpperCase();
  if (raw === 'NY' || raw === 'NEW YORK' || raw === 'NEW YORK CITY' || raw === 'NYC') return 'NYC';
  if (raw === 'CALIFORNIA') return 'CA';
  if (raw === 'COLORADO') return 'CO';
  if (raw === 'ILLINOIS') return 'IL';
  if (raw === 'EUROPEAN UNION' || raw === 'EU AI ACT') return 'EU';
  if (JURISDICTIONS.includes(raw)) return raw;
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
      statute: 'California CCPA ADMT + SB 464',
      html: noticeWrap(record, 'California CCPA ADMT Pre-Use Notice:', `${company} uses automated decision-making technology in ${ats}. Under California CCPA ADMT rules effective January 1, 2027, applicants may opt out of automated profiling and request human review. SB 464 demographic isolation strips race, gender, age, salary history, and disability before scoring.`)
    },
    CO: {
      statute: 'Colorado AI Act (SB 24-205)',
      html: noticeWrap(record, 'Colorado AI Act High-Risk Disclosure:', `${company} uses a high-risk algorithmic employment system in ${ats}. Under Colorado SB 24-205, applicants receive notice of algorithmic discrimination risk, the right to an explanation, and the right to human review.`)
    },
    NYC: {
      statute: 'NYC Local Law 144 AEDT',
      html: noticeWrap(record, 'NYC Local Law 144 AEDT Notice:', `${company} uses an automated employment decision tool in ${ats}. Under NYC Local Law 144, candidates receive AEDT notice, bias-audit availability, and instructions to request an alternative process.`)
    },
    IL: {
      statute: 'Illinois AI Video Interview Act (820 ILCS 42) & HB 3773',
      html: noticeWrap(record, 'Illinois AI Employment Notice:', `${company} may use AI analysis of video interviews and employment decisions in ${ats}. Under 820 ILCS 42 and HB 3773, applicants receive notice of AI use, consent rights, and an explanation of how the system works.`)
    },
    EU: {
      statute: 'EU AI Act Annex III',
      html: noticeWrap(record, 'EU AI Act Annex III Recruitment Attestation:', `${company} operates a high-risk recruitment AI system in ${ats}. Under the EU AI Act Annex III, candidates receive transparency notice, human oversight rights, and information about the system's intended purpose.`)
    }
  };

  const selected = record.state === 'MULTI' ? ['CA', 'CO', 'NYC', 'IL', 'EU'] : [catalog[record.state] ? record.state : 'CA'];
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
  normalizeState,
  noticesFor,
  verifiedBadgeHtml
};
