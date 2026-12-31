const LEGAL_NOTICE = {
  disclaimer: 'Technical compliance automation tool only; not legal advice. Statutory exposure figures are illustrative estimates.',
  terms_url: 'https://korsigil.com/terms',
  privacy_url: 'https://korsigil.com/privacy',
  data_retention: 'zero_pii_stored'
};

const ILLUSTRATIVE_PENALTY = 'Illustrative statutory exposure benchmark of $1,000 per employee under 2027 AI hiring enforcement frameworks.';

function withLegalNotice(payload) {
  return { ...payload, legal_notice: LEGAL_NOTICE };
}

module.exports = { LEGAL_NOTICE, ILLUSTRATIVE_PENALTY, withLegalNotice };
