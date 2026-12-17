import https from 'node:https';

export const DEFAULT_RAPIDAPI_HOST = 'mercado-libre7.p.rapidapi.com';

export function buildRapidApiListingRequest({ itemId = '', productUrl = '', apiKey = '', apiHost = '' } = {}) {
  const host = String(apiHost || DEFAULT_RAPIDAPI_HOST).trim();
  const numId = String(itemId || '').replace(/^MLB-?/i, '').trim();
  const targetUrl = numId ? `https://produto.mercadolivre.com.br/MLB-${numId}` : String(productUrl || '').trim();
  const endpoint = `https://${host}/listing_data`;
  const body = JSON.stringify({ listing_url: targetUrl });

  return {
    method: 'POST',
    endpoint,
    targetUrl,
    host,
    body,
    headers: {
      'x-rapidapi-key': String(apiKey || ''),
      'x-rapidapi-host': host,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    },
  };
}

export function extractFactsFromRapidApiResponse(payload = {}) {
  const root = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  if (!root || typeof root !== 'object') {
    return { title: '', imageUrl: '', specs: [], listingDescription: '' };
  }

  const title = String(root.title || root.name || '').replace(/\s+/g, ' ').trim();

  let imageUrl = '';
  const picList = Array.isArray(root.pictures)
    ? root.pictures
    : Array.isArray(root.images)
      ? root.images
      : [];
  for (const p of picList) {
    const candidate = typeof p === 'string' ? p : p?.secure_url || p?.url || '';
    if (candidate && /^https?:\/\//i.test(candidate)) {
      imageUrl = candidate;
      break;
    }
  }
  if (!imageUrl && typeof root.thumbnail === 'string' && /^https?:\/\//i.test(root.thumbnail)) {
    imageUrl = root.thumbnail;
  }
  if (!imageUrl && typeof root.image === 'string' && /^https?:\/\//i.test(root.image)) {
    imageUrl = root.image;
  }

  const specsMap = new Map();
  const rawAttrs = [
    ...(Array.isArray(root.attributes) ? root.attributes : []),
    ...(Array.isArray(root.specs) ? root.specs : []),
    ...(Array.isArray(root.technical_specifications) ? root.technical_specifications : []),
    ...(Array.isArray(root.characteristics) ? root.characteristics : []),
  ];

  for (const attr of rawAttrs) {
    if (!attr || typeof attr !== 'object') continue;
    const name = String(attr.name || attr.label || attr.key || '').replace(/\s+/g, ' ').trim();
    const val = String(attr.value_name || attr.value || attr.values?.[0]?.name || '').replace(/\s+/g, ' ').trim();
    if (!name || !val) continue;
    if (!specsMap.has(name.toLowerCase())) {
      specsMap.set(name.toLowerCase(), `- **${name}:** ${val}`);
    }
  }

  const rawDesc =
    typeof root.description === 'string'
      ? root.description
      : root.description?.plain_text || root.plain_text || '';
  const listingDescription = String(rawDesc || '').replace(/\s+/g, ' ').trim().slice(0, 400);

  return {
    title,
    imageUrl,
    specs: [...specsMap.values()].slice(0, 15),
    listingDescription,
  };
}

export function fetchRapidApiMercadoLivre({ itemId = '', productUrl = '', apiKey = '', apiHost = '' } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    return Promise.resolve({
      attempted: false,
      reason: 'RAPIDAPI_KEY ausente',
      status: null,
      data: null,
      error: null,
    });
  }

  const reqInfo = buildRapidApiListingRequest({ itemId, productUrl, apiKey: key, apiHost });

  return new Promise((resolve) => {
    const req = https.request(reqInfo.endpoint, { method: reqInfo.method, headers: reqInfo.headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          return resolve({
            attempted: true,
            reason: `HTTP ${res.statusCode}`,
            status: res.statusCode,
            data: null,
            error: `RapidAPI retornou ${res.statusCode}: ${body.slice(0, 150)}`,
          });
        }
        try {
          const parsed = JSON.parse(body);
          const extracted = extractFactsFromRapidApiResponse(parsed);
          return resolve({
            attempted: true,
            reason: 'ok',
            status: res.statusCode,
            data: extracted,
            error: null,
          });
        } catch (err) {
          return resolve({
            attempted: true,
            reason: 'JSON inválido',
            status: res.statusCode,
            data: null,
            error: `JSON inválido da RapidAPI: ${err.message}`,
          });
        }
      });
    });

    req.on('error', (err) => {
      resolve({
        attempted: true,
        reason: 'erro de rede',
        status: null,
        data: null,
        error: err.message,
      });
    });
    req.setTimeout(12000, () => {
      req.destroy();
      resolve({
        attempted: true,
        reason: 'timeout',
        status: null,
        data: null,
        error: 'Timeout RapidAPI',
      });
    });

    req.write(reqInfo.body);
    req.end();
  });
}
