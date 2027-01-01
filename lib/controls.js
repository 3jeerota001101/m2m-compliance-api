const { sanitizeCandidatePayload, PROTECTED_SB464_FIELDS } = require('./sanitize');
const { STATUTES, SUPPORTED_CODES } = require('./jurisdictions');

// Checklist items are the controls already named in lib/jurisdictions.js noticesFor
// and the existing preview checklist. SB 464 isolation is the product firewall rule
// already applied in every supported jurisdiction.
const CHECKLISTS = {
  CA: [
    { id: 'ca_admt_pre_use_notice', label: 'California CCPA ADMT pre-use notice for applicants', statute: STATUTES.CA },
    { id: 'ca_admt_opt_out', label: 'ADMT opt-out of automated profiling', statute: STATUTES.CA },
    { id: 'ca_admt_human_review', label: 'ADMT human review instructions', statute: STATUTES.CA },
    { id: 'sb464_isolation', label: 'SB 464 demographic isolation before ATS scoring', statute: STATUTES.CA }
  ],
  CO: [
    { id: 'co_ai_act_notice', label: 'Colorado AI Act SB 24-205 high-risk employment disclosure', statute: STATUTES.CO },
    { id: 'co_discrimination_risk_notice', label: 'Colorado notice of algorithmic discrimination risk', statute: STATUTES.CO },
    { id: 'co_explanation', label: 'Colorado applicant right to an explanation', statute: STATUTES.CO },
    { id: 'co_human_review', label: 'Colorado applicant explanation and human review path', statute: STATUTES.CO },
    { id: 'sb464_isolation', label: 'SB 464 demographic isolation before ATS scoring', statute: STATUTES.CO }
  ],
  NYC: [
    { id: 'nyc_ll144_notice', label: 'NYC Local Law 144 AEDT candidate notice', statute: STATUTES.NYC },
    { id: 'nyc_bias_audit', label: 'NYC AEDT bias-audit availability notice', statute: STATUTES.NYC },
    { id: 'nyc_alternative_process', label: 'NYC instructions to request an alternative process', statute: STATUTES.NYC },
    { id: 'sb464_isolation', label: 'SB 464 demographic isolation before ATS scoring', statute: STATUTES.NYC }
  ],
  IL: [
    { id: 'il_ai_notice', label: 'Illinois 820 ILCS 42 / HB 3773 AI employment notice', statute: STATUTES.IL },
    { id: 'il_ai_consent', label: 'Illinois consent rights for AI analysis of video interviews', statute: STATUTES.IL },
    { id: 'il_ai_explanation', label: 'Illinois explanation of how the AI employment system works', statute: STATUTES.IL },
    { id: 'sb464_isolation', label: 'SB 464 demographic isolation before ATS scoring', statute: STATUTES.IL }
  ],
  EU: [
    { id: 'eu_annex_iii', label: 'EU AI Act Annex III recruitment transparency notice', statute: STATUTES.EU },
    { id: 'eu_human_oversight', label: 'EU AI Act human oversight rights', statute: STATUTES.EU },
    { id: 'eu_intended_purpose', label: 'EU AI Act information about the system intended purpose', statute: STATUTES.EU },
    { id: 'sb464_isolation', label: 'SB 464 demographic isolation before ATS scoring', statute: STATUTES.EU }
  ]
};

function checklistFor(state) {
  if (state === 'MULTI') {
    return SUPPORTED_CODES.flatMap((code) => CHECKLISTS[code].map((item) => ({ ...item })));
  }
  return (CHECKLISTS[state] || []).map((item) => ({ ...item }));
}

function asIdSet(value) {
  const ids = new Set();
  if (!value) return ids;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object' && item.id) ids.add(String(item.id));
      else if (item) ids.add(String(item));
    }
    return ids;
  }
  if (typeof value === 'object') {
    for (const [key, present] of Object.entries(value)) {
      if (present === true || present === 'present' || present === 'installed' || present === 'published') {
        ids.add(key);
      }
    }
  }
  return ids;
}

function attestedMissing(controls, id) {
  if (!controls || typeof controls !== 'object' || Array.isArray(controls)) return false;
  const value = controls[id];
  return value === false || value === 'missing' || value === 'absent';
}

function evaluateControlGaps({ determination, ats, candidate_record, controls, published_notices }) {
  const jurisdiction = determination && determination.code ? determination.code : 'CA';
  const supported = !determination || determination.supported !== false;
  const inspected = [];
  if (candidate_record && typeof candidate_record === 'object') inspected.push('candidate_record');
  if (controls != null) inspected.push('controls');
  if (published_notices != null) inspected.push('published_notices');

  if (!supported) {
    return {
      jurisdiction,
      supported: false,
      ats_target: ats || null,
      inspected_inputs: inspected,
      items: [],
      missing: [],
      present: [],
      unverified: [],
      gap_count: 0,
      summary: `Jurisdiction ${jurisdiction} is outside the KorSigil catalogs CA, CO, NYC, IL, EU, and MULTI. No existing checklist was applied.`
    };
  }

  const presentIds = new Set([...asIdSet(controls), ...asIdSet(published_notices)]);
  const sanitized = candidate_record && typeof candidate_record === 'object'
    ? sanitizeCandidatePayload(candidate_record)
    : null;

  const items = checklistFor(jurisdiction).map((item) => {
    if (item.id === 'sb464_isolation') {
      if (!sanitized) {
        return {
          ...item,
          status: 'unverified',
          evidence: 'No candidate_record was supplied, so SB 464 field isolation was not inspected on this request.'
        };
      }
      if (sanitized.strippedFields.length) {
        return {
          ...item,
          status: 'gap_detected',
          evidence: `candidate_record contains SB 464 protected fields: ${sanitized.strippedFields.join(', ')}`,
          stripped_protected_fields: sanitized.strippedFields,
          protected_field_catalog: PROTECTED_SB464_FIELDS
        };
      }
      return {
        ...item,
        status: 'payload_isolated',
        evidence: 'candidate_record on this request contained none of the SB 464 protected fields.',
        stripped_protected_fields: [],
        protected_field_catalog: PROTECTED_SB464_FIELDS
      };
    }

    if (presentIds.has(item.id)) {
      return {
        ...item,
        status: 'present',
        evidence: 'Caller marked this existing checklist item present in controls or published_notices.'
      };
    }
    if (attestedMissing(controls, item.id)) {
      return {
        ...item,
        status: 'missing',
        evidence: 'Caller marked this existing checklist item missing in controls.'
      };
    }
    return {
      ...item,
      status: 'unverified',
      evidence: 'This request did not include published notice or control evidence for the item. The paid audit returns the statutory notice package.'
    };
  });

  const present = items.filter((item) => item.status === 'present' || item.status === 'payload_isolated');
  const missing = items.filter((item) => item.status === 'missing' || item.status === 'gap_detected' || item.status === 'unverified');
  const unverified = items.filter((item) => item.status === 'unverified');
  const gaps = items.filter((item) => item.status === 'missing' || item.status === 'gap_detected');

  let summary;
  if (gaps.length) {
    summary = `${gaps.length} control gap${gaps.length === 1 ? '' : 's'} detected for ${jurisdiction} from the supplied request evidence.`;
  } else if (unverified.length) {
    summary = `${unverified.length} ${jurisdiction} checklist item${unverified.length === 1 ? '' : 's'} remain unverified because this request did not include published notices or control evidence.`;
  } else {
    summary = `All inspected ${jurisdiction} checklist items were present in the supplied request evidence.`;
  }

  return {
    jurisdiction,
    supported: true,
    ats_target: ats || null,
    inspected_inputs: inspected,
    items,
    missing,
    present,
    unverified,
    gap_count: gaps.length,
    summary
  };
}

function missingChecklist(controlGap) {
  return (controlGap.items || [])
    .filter((item) => item.status !== 'present' && item.status !== 'payload_isolated')
    .map((item) => ({
      id: item.id,
      label: item.label,
      status: item.status,
      evidence: item.evidence
    }));
}

module.exports = {
  CHECKLISTS,
  checklistFor,
  evaluateControlGaps,
  missingChecklist
};
