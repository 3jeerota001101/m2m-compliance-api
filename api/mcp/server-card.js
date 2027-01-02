const { APP_URL } = require('../../lib/canonical');
const { record } = require('../../lib/monitor');

const CARD = {
  $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
  name: 'com.korsigil/admt-2027',
  title: 'KorSigil — 2027 ADMT & SB 464 Compliance API',
  description: 'Free exposure preview, outbound PII guard, multi-jurisdiction 2027 hiring compliance, $9 candidate screens, subscription API keys, and autonomous settlement.',
  version: '2.8.0',
  websiteUrl: APP_URL,
  remotes: [
    {
      type: 'streamable-http',
      url: `${APP_URL}/api/mcp`,
      supportedProtocolVersions: ['2024-11-05']
    }
  ]
};

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'ETag');
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  await record('discovery_server_card', req, 200);
  return res.status(200).json(CARD);
};
