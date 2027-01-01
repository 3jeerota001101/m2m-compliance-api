const fs = require('fs');
const path = require('path');
const { record } = require('./monitor');

const FILES = {
  llms: {
    file: path.join(__dirname, 'discovery', 'llms.txt'),
    type: 'text/plain; charset=utf-8',
    kind: 'discovery_llms'
  },
  catalog: {
    file: path.join(__dirname, 'discovery', 'ai-catalog.json'),
    type: 'application/json; charset=utf-8',
    kind: 'discovery_ai_catalog'
  },
  plugin: {
    file: path.join(__dirname, 'discovery', 'ai-plugin.json'),
    type: 'application/json; charset=utf-8',
    kind: 'discovery_ai_plugin'
  }
};

function readDiscovery(name) {
  const spec = FILES[name];
  if (!spec) throw new Error('DISCOVERY_FILE_UNKNOWN');
  return { ...spec, body: fs.readFileSync(spec.file, 'utf8') };
}

const PUBLIC_PATH = {
  llms: '/llms.txt',
  catalog: '/.well-known/ai-catalog.json',
  plugin: '/.well-known/ai-plugin.json'
};

async function serveDiscovery(name, req, res) {
  const spec = readDiscovery(name);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  res.setHeader('Content-Type', spec.type);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error_code: 'METHOD_NOT_ALLOWED' });
  }
  await record(spec.kind, {
    method: req.method,
    url: PUBLIC_PATH[name],
    headers: req.headers
  }, 200);
  if (req.method === 'HEAD') return res.status(200).end();
  return res.status(200).send(spec.body);
}

module.exports = { FILES, readDiscovery, serveDiscovery };
