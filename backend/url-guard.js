const net = require('node:net');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');

const MAX_URL_LENGTH = 2048;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;

const MERCADO_LIVRE_DOMAINS = Object.freeze([
  'mercadolivre.com',
  'mercadolivre.com.br',
  'mercadolibre.com',
  'mercadolibre.com.ar',
  'mercadolibre.com.mx',
  'mercadolibre.com.co',
  'mercadolibre.com.cl',
  'mercadolibre.com.pe',
  'mercadolibre.com.uy',
  'mercadolibre.com.ec',
  'mercadolibre.com.ve',
  'mercadolibre.cl',
  'meli.la'
]);

const SUPPORTED_MARKETPLACE_DOMAINS = Object.freeze([
  ...MERCADO_LIVRE_DOMAINS,
  'amazon.com.br',
  'amazon.com',
  'amzn.to',
  'a.co',
  'shopee.com.br',
  's.shopee.com.br',
  'shp.ee',
  'magazineluiza.com.br',
  'magalu.com',
  'magalu.com.br',
  'divulgador.magalu.com',
  'americanas.com.br',
  'casasbahia.com.br',
  'kabum.com.br'
]);

const BLOCKED_EXACT_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  '169.254.169.254'
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.arpa',
  '.localdomain',
  '.home.arpa'
];

class UrlSecurityError extends Error {
  constructor(message, code = 'URL_VALIDATION_ERROR', statusCode = 400) {
    super(message);
    this.name = 'UrlSecurityError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

class UrlUpstreamError extends Error {
  constructor(message, code = 'UPSTREAM_ERROR', statusCode = 502) {
    super(message);
    this.name = 'UrlUpstreamError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function normalizeHostname(hostname) {
  if (typeof hostname !== 'string') return '';
  let clean = hostname.trim().toLowerCase();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  const zoneIndex = clean.indexOf('%');
  if (zoneIndex !== -1) {
    clean = clean.slice(0, zoneIndex);
  }
  return clean.replace(/\.+$/, '');
}

function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    value = (value * 256) + num;
  }
  return value >>> 0;
}

const BLOCKED_IPV4_CIDRS = [
  ['0.0.0.0', 8],       // "This" network
  ['10.0.0.0', 8],      // RFC 1918
  ['100.64.0.0', 10],   // CGNAT RFC 6598
  ['127.0.0.0', 8],     // Loopback
  ['169.254.0.0', 16],  // Link-local / Cloud metadata
  ['172.16.0.0', 12],   // RFC 1918
  ['192.0.0.0', 24],    // IETF Protocol Assignments
  ['192.0.2.0', 24],    // TEST-NET-1
  ['192.88.99.0', 24],  // 6to4 Relay Anycast
  ['192.168.0.0', 16],  // RFC 1918
  ['198.18.0.0', 15],   // Benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24],  // TEST-NET-3
  ['224.0.0.0', 4],     // Multicast
  ['240.0.0.0', 4]      // Reserved + Broadcast (255.255.255.255)
].map(([cidrIp, prefix]) => {
  const netInt = ipv4ToInt(cidrIp);
  const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0);
  return { netInt: (netInt & mask) >>> 0, mask };
});

function isBlockedIpv4Int(ipInt) {
  for (const { netInt, mask } of BLOCKED_IPV4_CIDRS) {
    if (((ipInt & mask) >>> 0) === netInt) {
      return true;
    }
  }
  return false;
}

function parseIpv6ToBigInt(rawIp) {
  let ip = rawIp.toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  if (ip.includes('%')) {
    return null; // Zone index not allowed in public network targets
  }

  // Handle embedded IPv4 tail if present (e.g., ::ffff:127.0.0.1)
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4Part = ip.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  let groups;
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    groups = ip.split(':');
  }

  if (groups.length !== 8) return null;

  let result = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    result = (result << 16n) | BigInt(parseInt(g, 16));
  }
  return result;
}

function maskIpv6Prefix(value, prefixBits) {
  const shift = BigInt(128 - prefixBits);
  return value >> shift;
}

function isBlockedIpv6BigInt(v6) {
  // ::/128 unspecified and ::1/128 loopback
  if (v6 === 0n || v6 === 1n) return true;

  // ::ffff:0:0/96 IPv4-mapped IPv6
  if ((v6 >> 32n) === 0xffffn) {
    const embeddedV4 = Number(v6 & 0xffffffffn) >>> 0;
    return isBlockedIpv4Int(embeddedV4);
  }

  // ::/96 IPv4-compatible IPv6 (deprecated, block entirely)
  if ((v6 >> 32n) === 0n) return true;

  // ::ffff:0:0:0/96 IPv4-translated (RFC 2765)
  if ((v6 >> 32n) === 0xffff0000n) return true;

  // 64:ff9b::/96 (NAT64) and 64:ff9b:1::/48 (Local-use NAT64)
  if (maskIpv6Prefix(v6, 96) === 0x0064ff9b0000000000000000n) return true;
  if (maskIpv6Prefix(v6, 48) === 0x0064ff9b0001n) return true;

  // 100::/64 (Discard-only)
  if (maskIpv6Prefix(v6, 64) === 0x0100000000000000n) return true;

  // 2001::/32 (Teredo)
  if (maskIpv6Prefix(v6, 32) === 0x20010000n) return true;

  // 2001:2::/48 (Benchmarking)
  if (maskIpv6Prefix(v6, 48) === 0x200100020000n) return true;

  // 2001:db8::/32 (Documentation)
  if (maskIpv6Prefix(v6, 32) === 0x20010db8n) return true;

  // 2001:10::/28 (ORCHID) and 2001:20::/28 (ORCHIDv2 RFC 7343)
  if (maskIpv6Prefix(v6, 28) === 0x2001001n) return true;
  if (maskIpv6Prefix(v6, 28) === 0x2001002n) return true;

  // 2002::/16 (6to4 - can embed private IPv4)
  if (maskIpv6Prefix(v6, 16) === 0x2002n) return true;

  // fc00::/7 (Unique Local Address, includes fd00:ec2::254 AWS metadata)
  if (maskIpv6Prefix(v6, 7) === 0x7en) return true;

  // fe80::/10 (Link-local)
  if (maskIpv6Prefix(v6, 10) === 0x3fan) return true;

  // fec0::/10 (Deprecated Site-local)
  if (maskIpv6Prefix(v6, 10) === 0x3fbn) return true;

  // ff00::/8 (Multicast)
  if (maskIpv6Prefix(v6, 8) === 0xffn) return true;

  return false;
}

function isBlockedIp(rawIp) {
  if (typeof rawIp !== 'string' || !rawIp.trim()) return true;
  const trimmed = rawIp.trim();
  if (trimmed.includes('%')) return true;

  let candidate = trimmed;
  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    candidate = candidate.slice(1, -1);
  }

  const family = net.isIP(candidate);
  if (family === 4) {
    const v4Int = ipv4ToInt(candidate);
    return v4Int === null ? true : isBlockedIpv4Int(v4Int);
  }
  if (family === 6) {
    const v6 = parseIpv6ToBigInt(candidate);
    return v6 === null ? true : isBlockedIpv6BigInt(v6);
  }

  // Fallback parser checks if alternative/non-canonical literal reached here
  const maybeV4 = ipv4ToInt(candidate);
  if (maybeV4 !== null) {
    return isBlockedIpv4Int(maybeV4);
  }
  const maybeV6 = parseIpv6ToBigInt(candidate);
  if (maybeV6 !== null) {
    return isBlockedIpv6BigInt(maybeV6);
  }

  return true;
}

function isBlockedHostname(hostname) {
  const clean = normalizeHostname(hostname);
  if (!clean) return true;
  if (BLOCKED_EXACT_HOSTNAMES.has(clean)) return true;
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => clean.endsWith(suffix));
}

function isDomainAllowed(hostname, allowedDomains = MERCADO_LIVRE_DOMAINS) {
  const clean = normalizeHostname(hostname);
  if (!clean || clean.length > 253) return false;
  if (clean.includes('..') || clean.includes('_')) return false;
  if (net.isIP(clean) !== 0) return false;

  return allowedDomains.some((domain) => {
    const normalizedDomain = domain.toLowerCase();
    return clean === normalizedDomain || clean.endsWith(`.${normalizedDomain}`);
  });
}

function isShortenedMercadoLivreUrl(parsedUrl) {
  const host = normalizeHostname(parsedUrl.hostname);
  if (!isDomainAllowed(host, MERCADO_LIVRE_DOMAINS)) return false;
  if (host === 'meli.la' || host.endsWith('.meli.la')) return true;
  return parsedUrl.pathname.toLowerCase().startsWith('/sec/');
}

function validateUrlSyntax(rawUrl, options = {}) {
  const allowedDomains = options.allowedDomains || MERCADO_LIVRE_DOMAINS;

  if (typeof rawUrl !== 'string') {
    throw new UrlSecurityError('URL inválida.', 'INVALID_URL', 400);
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    throw new UrlSecurityError('URL inválida ou excede o tamanho máximo permitido.', 'INVALID_URL', 400);
  }

  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new UrlSecurityError('URL contém caracteres não permitidos.', 'INVALID_URL', 400);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UrlSecurityError('Formato de URL inválido.', 'INVALID_URL', 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlSecurityError('Protocolo de URL não permitido. Utilize HTTP ou HTTPS.', 'DISALLOWED_PROTOCOL', 400);
  }

  if (parsed.username || parsed.password) {
    throw new UrlSecurityError('Credenciais embutidas na URL não são permitidas.', 'DISALLOWED_CREDENTIALS', 400);
  }

  // WHATWG URL sets parsed.port = '' for default ports (80 for http, 443 for https)
  if (parsed.port !== '') {
    throw new UrlSecurityError('Porta explícita não permitida na URL.', 'DISALLOWED_PORT', 400);
  }

  const rawHost = parsed.hostname;
  if (!rawHost || rawHost.includes('%')) {
    throw new UrlSecurityError('Host inválido ou não permitido.', 'DISALLOWED_HOST', 400);
  }

  const cleanHost = normalizeHostname(rawHost);
  if (!cleanHost || net.isIP(cleanHost) !== 0) {
    throw new UrlSecurityError('Endereços IP literais não são permitidos.', 'DISALLOWED_HOST', 400);
  }

  if (isBlockedHostname(cleanHost)) {
    throw new UrlSecurityError('Host de destino não permitido.', 'DISALLOWED_HOST', 400);
  }

  if (!isDomainAllowed(cleanHost, allowedDomains)) {
    throw new UrlSecurityError('Domínio não permitido pela política de segurança.', 'DISALLOWED_HOST', 400);
  }

  return parsed;
}

async function defaultDnsLookup(hostname, opts) {
  return dns.promises.lookup(hostname, opts);
}

async function resolveAndValidateHost(hostname, dnsLookup = defaultDnsLookup, options = {}) {
  const cleanHost = normalizeHostname(hostname);
  if (!cleanHost || isBlockedHostname(cleanHost)) {
    throw new UrlSecurityError('Host de destino não permitido.', 'DISALLOWED_HOST', 400);
  }

  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : null;

  let addresses;
  let timer = null;
  try {
    const lookupPromise = Promise.resolve().then(() => dnsLookup(cleanHost, { all: true, verbatim: true }));
    if (timeoutMs !== null) {
      // Evita UnhandledPromiseRejection caso o lookup rejeite após o timeout vencer o race
      lookupPromise.catch(() => {});
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new UrlUpstreamError('Tempo limite excedido ao resolver DNS do destino.', 'REQUEST_TIMEOUT', 504));
        }, timeoutMs);
      });
      addresses = await Promise.race([lookupPromise, timeoutPromise]);
    } else {
      addresses = await lookupPromise;
    }
  } catch (err) {
    if (err instanceof UrlUpstreamError || err instanceof UrlSecurityError) {
      throw err;
    }
    throw new UrlUpstreamError('Não foi possível resolver o host informado.', 'DNS_RESOLUTION_FAILED', 502);
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new UrlUpstreamError('Não foi possível resolver o host informado.', 'DNS_RESOLUTION_FAILED', 502);
  }

  for (const entry of addresses) {
    if (!entry || typeof entry.address !== 'string' || isBlockedIp(entry.address)) {
      throw new UrlSecurityError('Destino de rede não permitido.', 'BLOCKED_IP', 400);
    }
  }

  return addresses;
}

function createPinnedLookup(validatedAddresses) {
  if (!Array.isArray(validatedAddresses) || validatedAddresses.length === 0) {
    throw new UrlUpstreamError('Nenhum endereço validado disponível para conexão.', 'DNS_RESOLUTION_FAILED', 502);
  }

  const allEntries = validatedAddresses.map((entry) => ({
    address: entry.address,
    family: entry.family || (net.isIP(entry.address) === 6 ? 6 : 4)
  }));
  const primary = allEntries[0];

  return function pinnedLookup(_hostname, opts, callback) {
    let cb = callback;
    let options = opts;
    if (typeof options === 'function') {
      cb = options;
      options = {};
    }

    process.nextTick(() => {
      if (options && options.all) {
        cb(null, allEntries);
        return;
      }
      const selected = (options && (options.family === 4 || options.family === 6))
        ? (allEntries.find((entry) => entry.family === options.family) || primary)
        : primary;
      cb(null, selected.address, selected.family);
    });
  };
}

function isTlsError(err) {
  if (!err) return false;
  const code = typeof err.code === 'string' ? err.code : '';
  return (
    code.startsWith('ERR_TLS_') ||
    code.includes('CERT') ||
    code.includes('SSL') ||
    code.includes('UNABLE_TO_VERIFY') ||
    code.includes('HOSTNAME_MISMATCH') ||
    code.includes('DEPTH_ZERO_SELF_SIGNED_CERT') ||
    code.includes('SELF_SIGNED_CERT_IN_CHAIN')
  );
}

function defaultHttpRequest({
  parsedUrl,
  method,
  pinnedAddresses,
  timeoutMs,
  maxResponseBytes,
  readBody = false,
  port,
  tlsOptions
}) {
  return new Promise((resolve, reject) => {
    const transport = parsedUrl.protocol === 'https:' ? https : http;
    const pinnedLookup = createPinnedLookup(pinnedAddresses);
    const normalizedHost = normalizeHostname(parsedUrl.hostname);
    const targetPort = Number.isInteger(port) && port > 0
      ? port
      : (parsedUrl.protocol === 'https:' ? 443 : 80);

    let settled = false;
    let timer = null;

    const finishError = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(err);
    };

    const finishSuccess = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    const requestOptions = {
      protocol: parsedUrl.protocol,
      hostname: normalizedHost,
      port: targetPort,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method,
      agent: false,
      lookup: pinnedLookup,
      headers: {
        'User-Agent': 'AchadoCertoBot/1.0',
        'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8'
      }
    };

    if (parsedUrl.protocol === 'https:') {
      requestOptions.servername = normalizedHost;
      requestOptions.rejectUnauthorized = true;
      if (tlsOptions && tlsOptions.ca) {
        requestOptions.ca = tlsOptions.ca;
      }
    }

    const req = transport.request(requestOptions, (res) => {
      let receivedBytes = 0;

      res.on('aborted', () => {
        finishError(new UrlUpstreamError('Conexão interrompida ao validar destino.', 'NETWORK_ERROR', 502));
      });

      res.on('error', () => {
        finishError(new UrlUpstreamError('Erro de leitura ao validar destino.', 'NETWORK_ERROR', 502));
      });

      // HEAD não transfere corpo; Content-Length representa o recurso GET equivalente (RFC 9110)
      if (method === 'HEAD') {
        res.on('data', (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > maxResponseBytes) {
            finishError(new UrlUpstreamError('Resposta externa excedeu o tamanho máximo permitido.', 'RESPONSE_TOO_LARGE', 502));
            req.destroy();
            res.destroy();
          }
        });

        res.on('end', () => {
          finishSuccess({
            statusCode: res.statusCode || 0,
            headers: res.headers || {},
            bytesRead: receivedBytes
          });
        });
        return;
      }

      // Quando apenas cabeçalhos e Location são necessários, encerrar antes de baixar o corpo HTML
      if (!readBody) {
        const result = {
          statusCode: res.statusCode || 0,
          headers: res.headers || {},
          bytesRead: 0
        };
        finishSuccess(result);
        res.destroy();
        req.destroy();
        return;
      }

      const contentLengthHeader = res.headers['content-length'];
      if (contentLengthHeader !== undefined) {
        const declaredSize = Number(contentLengthHeader);
        if (Number.isFinite(declaredSize) && declaredSize > maxResponseBytes) {
          finishError(new UrlUpstreamError('Resposta externa excedeu o tamanho máximo permitido.', 'RESPONSE_TOO_LARGE', 502));
          req.destroy();
          res.destroy();
          return;
        }
      }

      res.on('data', (chunk) => {
        receivedBytes += chunk.length;
        if (receivedBytes > maxResponseBytes) {
          finishError(new UrlUpstreamError('Resposta externa excedeu o tamanho máximo permitido.', 'RESPONSE_TOO_LARGE', 502));
          req.destroy();
          res.destroy();
        }
      });

      res.on('end', () => {
        finishSuccess({
          statusCode: res.statusCode || 0,
          headers: res.headers || {},
          bytesRead: receivedBytes
        });
      });
    });

    timer = setTimeout(() => {
      finishError(new UrlUpstreamError('Tempo limite excedido ao validar URL externa.', 'REQUEST_TIMEOUT', 504));
      req.destroy();
    }, timeoutMs);

    req.on('error', (err) => {
      if (isTlsError(err)) {
        finishError(new UrlUpstreamError('Falha na validação TLS do destino externo.', 'TLS_ERROR', 502));
        return;
      }
      finishError(new UrlUpstreamError('Falha ao conectar ao destino externo.', 'NETWORK_ERROR', 502));
    });

    req.end();
  });
}

async function safeExpandUrl(initialUrl, options = {}) {
  const allowedDomains = options.allowedDomains || MERCADO_LIVRE_DOMAINS;
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : DEFAULT_MAX_REDIRECTS;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = Number.isFinite(options.maxResponseBytes) && options.maxResponseBytes > 0
    ? options.maxResponseBytes
    : DEFAULT_MAX_RESPONSE_BYTES;
  const dnsLookup = options.dnsLookup || defaultDnsLookup;
  const httpRequest = options.httpRequest || defaultHttpRequest;

  const deadline = Date.now() + timeoutMs;
  let currentUrl = initialUrl;
  let initialNormalizedHref = null;

  for (let hops = 0; ; hops++) {
    const parsedUrl = validateUrlSyntax(currentUrl, { allowedDomains });
    if (initialNormalizedHref === null) {
      initialNormalizedHref = parsedUrl.href;
    }

    const remainingBeforeDns = deadline - Date.now();
    if (remainingBeforeDns <= 0) {
      throw new UrlUpstreamError('Tempo limite excedido ao validar URL externa.', 'REQUEST_TIMEOUT', 504);
    }

    const pinnedAddresses = await resolveAndValidateHost(parsedUrl.hostname, dnsLookup, {
      timeoutMs: remainingBeforeDns
    });

    const remainingBeforeHead = deadline - Date.now();
    if (remainingBeforeHead <= 0) {
      throw new UrlUpstreamError('Tempo limite excedido ao validar URL externa.', 'REQUEST_TIMEOUT', 504);
    }

    let response = await httpRequest({
      parsedUrl,
      method: 'HEAD',
      pinnedAddresses,
      timeoutMs: remainingBeforeHead,
      maxResponseBytes,
      readBody: false
    });

    // Fallback para GET estritamente quando HEAD não é suportado pelo servidor (405/501);
    // respostas 403 são controles de acesso e não devem ser contornadas com GET.
    if (response.statusCode === 405 || response.statusCode === 501) {
      const remainingBeforeGet = deadline - Date.now();
      if (remainingBeforeGet <= 0) {
        throw new UrlUpstreamError('Tempo limite excedido ao validar URL externa.', 'REQUEST_TIMEOUT', 504);
      }

      response = await httpRequest({
        parsedUrl,
        method: 'GET',
        pinnedAddresses,
        timeoutMs: remainingBeforeGet,
        maxResponseBytes,
        readBody: false
      });
    }

    const statusCode = response.statusCode;
    const isRedirect = statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308;

    if (!isRedirect) {
      return {
        finalUrl: parsedUrl.href,
        statusCode,
        redirects: hops,
        expanded: hops > 0 && parsedUrl.href !== initialNormalizedHref
      };
    }

    const rawLocation = response.headers ? response.headers.location : undefined;
    const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
    if (!location || typeof location !== 'string' || !location.trim()) {
      throw new UrlUpstreamError('Redirecionamento inválido sem destino.', 'MISSING_REDIRECT_LOCATION', 502);
    }

    if (hops >= maxRedirects) {
      throw new UrlSecurityError('Número máximo de redirecionamentos excedido.', 'TOO_MANY_REDIRECTS', 400);
    }

    let nextHref;
    try {
      nextHref = new URL(location.trim(), parsedUrl.href).href;
    } catch {
      throw new UrlSecurityError('Destino de redirecionamento inválido.', 'INVALID_URL', 400);
    }

    currentUrl = nextHref;
  }
}

module.exports = {
  MAX_URL_LENGTH,
  DEFAULT_MAX_REDIRECTS,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  MERCADO_LIVRE_DOMAINS,
  SUPPORTED_MARKETPLACE_DOMAINS,
  UrlSecurityError,
  UrlUpstreamError,
  normalizeHostname,
  isBlockedIp,
  isBlockedHostname,
  isDomainAllowed,
  isShortenedMercadoLivreUrl,
  validateUrlSyntax,
  resolveAndValidateHost,
  createPinnedLookup,
  defaultHttpRequest,
  safeExpandUrl
};
