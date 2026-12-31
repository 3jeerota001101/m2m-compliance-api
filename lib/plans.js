const PLANS = {
  audit: {
    id: 'audit',
    product: 'korsigil-2027-admt',
    name: 'Single Audit Pass',
    mode: 'payment',
    amountCents: 49700,
    amountUsd: 497,
    audits: 1,
    screens: 0,
    unlimitedAudits: false,
    unlimitedScreens: false,
    webhookPriority: false,
    priceEnv: 'STRIPE_PRICE_ID_AUDIT',
    interval: null
  },
  screen: {
    id: 'screen',
    product: 'korsigil-screen-candidate',
    name: 'Candidate Screen',
    mode: 'payment',
    amountCents: 900,
    amountUsd: 9,
    audits: 0,
    screens: 1,
    unlimitedAudits: false,
    unlimitedScreens: false,
    webhookPriority: false,
    priceEnv: 'STRIPE_PRICE_ID_SCREEN',
    interval: null
  },
  growth: {
    id: 'growth',
    product: 'korsigil-growth-retainer',
    name: 'Growth Compliance Retainer',
    mode: 'subscription',
    amountCents: 99700,
    amountUsd: 997,
    audits: 10,
    screens: 250,
    unlimitedAudits: false,
    unlimitedScreens: false,
    webhookPriority: false,
    priceEnv: 'STRIPE_PRICE_ID_GROWTH',
    interval: 'month'
  },
  enterprise: {
    id: 'enterprise',
    product: 'korsigil-enterprise-firewall',
    name: 'Enterprise ATS Firewall',
    mode: 'subscription',
    amountCents: 299700,
    amountUsd: 2997,
    audits: 0,
    screens: 0,
    unlimitedAudits: true,
    unlimitedScreens: true,
    webhookPriority: true,
    priceEnv: 'STRIPE_PRICE_ID_ENTERPRISE',
    interval: 'month'
  }
};

function resolvePlan(value) {
  const raw = String(value || 'audit').trim().toLowerCase();
  if (raw === 'screen' || raw === 'screen-candidate') return PLANS.screen;
  if (raw === 'growth' || raw === 'retainer') return PLANS.growth;
  if (raw === 'enterprise' || raw === 'firewall') return PLANS.enterprise;
  return PLANS.audit;
}

function planPriceId(plan) {
  return String(process.env[plan.priceEnv] || '').trim().replace(/^['"]|['"]$/g, '');
}

function planFromMetadata(metadata = {}, amountTotal) {
  if (metadata.plan) return resolvePlan(metadata.plan);
  if (metadata.product === PLANS.growth.product) return PLANS.growth;
  if (metadata.product === PLANS.enterprise.product) return PLANS.enterprise;
  if (metadata.product === PLANS.screen.product) return PLANS.screen;
  if (Number(amountTotal) === PLANS.growth.amountCents) return PLANS.growth;
  if (Number(amountTotal) === PLANS.enterprise.amountCents) return PLANS.enterprise;
  if (Number(amountTotal) === PLANS.screen.amountCents) return PLANS.screen;
  return PLANS.audit;
}

module.exports = { PLANS, resolvePlan, planPriceId, planFromMetadata };
