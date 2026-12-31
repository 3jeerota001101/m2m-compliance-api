const PROTECTED_SB464_FIELDS = [
  'race', 'ethnicity', 'gender', 'sex', 'sexual_orientation',
  'age', 'date_of_birth', 'dob', 'disability', 'disabled',
  'salary_history', 'current_salary', 'compensation_band', 'pay_data'
];

function sanitizeCandidatePayload(candidate) {
  if (!candidate || typeof candidate !== 'object') {
    return { sanitized: {}, strippedFields: [] };
  }
  const strippedFields = [];

  function walk(value, path) {
    if (Array.isArray(value)) {
      return value.map((item, index) => walk(item, `${path}[${index}]`));
    }
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      if (PROTECTED_SB464_FIELDS.includes(key.toLowerCase())) {
        strippedFields.push(childPath);
      } else {
        out[key] = walk(child, childPath);
      }
    }
    return out;
  }

  return { sanitized: walk(candidate, ''), strippedFields };
}

module.exports = { PROTECTED_SB464_FIELDS, sanitizeCandidatePayload };
