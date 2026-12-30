function cleanEnvValue(value) {
  let text = String(value == null ? '' : value).trim();
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      text = text.slice(1, -1).trim();
    }
  }
  return text;
}

function httpsUrl(value) {
  const text = cleanEnvValue(value);
  return /^https:\/\//i.test(text) ? text.replace(/\/+$/, '') : '';
}

function pairedCredentials(urlName, tokenName) {
  const url = httpsUrl(process.env[urlName]);
  const token = cleanEnvValue(process.env[tokenName]);
  return url && token ? { url, token } : null;
}

function prefixedCredentials(urlSuffix, tokenSuffix) {
  for (const key of Object.keys(process.env)) {
    if (key === urlSuffix || !key.endsWith(urlSuffix)) continue;
    if (key.includes('READ_ONLY')) continue;
    const prefix = key.slice(0, key.length - urlSuffix.length);
    if (prefix && !prefix.endsWith('_')) continue;
    const url = httpsUrl(process.env[key]);
    const token = cleanEnvValue(process.env[`${prefix}${tokenSuffix}`]);
    if (url && token) return { url, token };
  }
  return null;
}

function storeConfig() {
  return pairedCredentials('KV_REST_API_URL', 'KV_REST_API_TOKEN')
    || pairedCredentials('UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN')
    || prefixedCredentials('KV_REST_API_URL', 'KV_REST_API_TOKEN')
    || prefixedCredentials('UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN');
}

function storeError() {
  const err = new Error('RECEIPT_STORE_UNAVAILABLE');
  err.code = 'RECEIPT_STORE_UNAVAILABLE';
  return err;
}

function assertStoreConfig() {
  if (!storeConfig()) throw storeError();
}

function isPipeline(command) {
  return Array.isArray(command) && command.length > 0 && Array.isArray(command[0]);
}

async function redis(command) {
  const config = storeConfig();
  if (!config) throw storeError();

  const pipeline = isPipeline(command);
  let res;
  let data;
  try {
    res = await fetch(pipeline ? `${config.url}/pipeline` : config.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(command)
    });
    data = await res.json();
  } catch (_) {
    throw storeError();
  }

  if (!res.ok) throw storeError();
  if (pipeline) {
    if (!Array.isArray(data) || data.some((row) => row && row.error)) throw storeError();
    return data;
  }
  if (!data || data.error) throw storeError();
  return data;
}

module.exports = { redis, assertStoreConfig };
