const crypto = require('node:crypto');

const ALLOWED_ADMIN_PANELS = Object.freeze(Object.assign(Object.create(null), {
  'configuracao-afiliados.html': 'configuracao-afiliados.html',
  'gerenciador-afiliados.html': 'gerenciador-afiliados.html',
  'gerador-posts-ia.html': 'gerador-posts-ia.html',
  'teste.html': 'teste.html'
}));

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty'
]);

const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
});

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch]);
}

function safeJsonLd(data) {
  return JSON.stringify(data, null, 4)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeHttpUrl(rawUrl, fallback = '') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return fallback;
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return fallback;
    }
    return parsed.href;
  } catch {
    return fallback;
  }
}

function isValidProductId(id) {
  return typeof id === 'string' && !FORBIDDEN_KEYS.has(id) && /^[a-zA-Z0-9_-]{1,120}$/.test(id);
}

function sanitizePageKey(pagina) {
  if (typeof pagina !== 'string') return null;
  const trimmed = pagina.trim();
  if (!trimmed || trimmed.length > 120 || FORBIDDEN_KEYS.has(trimmed)) {
    return null;
  }
  if (!/^[a-zA-Z0-9._/\-]{1,120}$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function extractAdminToken(req) {
  if (!req || !req.headers) return null;
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) {
      const token = match[1].trim();
      if (token.length > 0) return token;
    }
  }
  const customHeader = req.headers['x-admin-token'];
  if (typeof customHeader === 'string') {
    const token = customHeader.trim();
    if (token.length > 0) return token;
  }
  return null;
}

function safeCompareToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (provided.length === 0 || expected.length === 0) return false;
  const hashA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function requireAdminAuth(req, res, next) {
  const expectedToken = (process.env.ADMIN_API_TOKEN || '').trim();
  if (!expectedToken || expectedToken.length < 16) {
    return res.status(503).json({
      sucesso: false,
      erro: 'Autenticação administrativa não configurada no servidor.'
    });
  }

  const provided = extractAdminToken(req);
  if (!provided || !safeCompareToken(provided, expectedToken)) {
    res.set('WWW-Authenticate', 'Bearer');
    return res.status(401).json({
      sucesso: false,
      erro: 'Não autorizado.'
    });
  }

  return next();
}

function isLocalEnvironment() {
  return !process.env.VERCEL && process.env.NODE_ENV !== 'production';
}

function isLocalPostSaveEnabled() {
  return isLocalEnvironment() && process.env.ENABLE_LOCAL_POST_SAVE === 'true';
}

function isLocalAdminPanelsEnabled() {
  return isLocalEnvironment() && process.env.ENABLE_LOCAL_ADMIN_PANELS === 'true';
}

function isLoopbackRequest(req) {
  const addr = (req && req.socket && req.socket.remoteAddress) || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function buildCorsOptions() {
  const rawAllowed = process.env.ALLOWED_ORIGIN || '';
  const allowlist = rawAllowed
    .split(',')
    .map(item => item.trim())
    .filter(item => item.length > 0 && item !== '*' && item.toLowerCase() !== 'null');

  return {
    origin(origin, callback) {
      if (origin === undefined) {
        return callback(null, true);
      }
      if (typeof origin !== 'string' || origin.trim().toLowerCase() === 'null') {
        return callback(null, false);
      }
      if (allowlist.includes(origin)) {
        return callback(null, true);
      }
      if (isLocalEnvironment() && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: false,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Admin-Token'],
    methods: ['GET', 'POST', 'OPTIONS']
  };
}

function logSafeError(context, err) {
  const code = err && err.code ? `[${err.code}] ` : '';
  const msg = err && err.message ? err.message : 'Erro desconhecido';
  console.error(context, `${code}${msg}`);
}

module.exports = {
  ALLOWED_ADMIN_PANELS,
  FORBIDDEN_KEYS,
  escapeHtml,
  safeJsonLd,
  sanitizeHttpUrl,
  isValidProductId,
  sanitizePageKey,
  extractAdminToken,
  safeCompareToken,
  requireAdminAuth,
  isLocalEnvironment,
  isLocalPostSaveEnabled,
  isLocalAdminPanelsEnabled,
  isLoopbackRequest,
  buildCorsOptions,
  logSafeError
};
