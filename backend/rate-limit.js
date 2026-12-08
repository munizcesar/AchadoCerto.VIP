const net = require('node:net');

function normalizeIp(rawIp) {
  if (typeof rawIp !== 'string') return '';
  let candidate = rawIp.trim();
  if (!candidate) return '';

  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    candidate = candidate.slice(1, -1);
  }

  if (candidate.toLowerCase().startsWith('::ffff:')) {
    const mappedV4 = candidate.slice(7);
    if (net.isIP(mappedV4) === 4) {
      candidate = mappedV4;
    }
  }

  return net.isIP(candidate) !== 0 ? candidate : '';
}

function parseRightmostValidIp(headerValue) {
  const raw = Array.isArray(headerValue) ? headerValue.join(',') : headerValue;
  if (typeof raw !== 'string' || !raw.trim()) return '';

  const parts = raw.split(',');
  for (let i = parts.length - 1; i >= 0; i--) {
    const valid = normalizeIp(parts[i]);
    if (valid) return valid;
  }
  return '';
}

function resolveClientIp(req, options = {}) {
  const isVercel = typeof options.isVercel === 'boolean'
    ? options.isVercel
    : Boolean(process.env.VERCEL);

  const socketIp = normalizeIp(req && req.socket && req.socket.remoteAddress);

  if (!isVercel) {
    return socketIp || 'unknown';
  }

  const headers = (req && req.headers) || {};

  const vercelForwarded = parseRightmostValidIp(headers['x-vercel-forwarded-for']);
  if (vercelForwarded) return vercelForwarded;

  const rawRealIp = Array.isArray(headers['x-real-ip'])
    ? headers['x-real-ip'][headers['x-real-ip'].length - 1]
    : headers['x-real-ip'];
  const realIp = normalizeIp(rawRealIp);
  if (realIp) return realIp;

  const forwarded = parseRightmostValidIp(headers['x-forwarded-for']);
  if (forwarded) return forwarded;

  return socketIp || 'unknown';
}

function pruneAndEnsureCapacity(store, maxEntries, currentTime) {
  if (store.size < maxEntries) return;

  for (const [k, entry] of store.entries()) {
    if (currentTime >= entry.resetAt) {
      store.delete(k);
    }
  }

  while (store.size >= maxEntries) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }
}

/**
 * Rate limiter em memória POR INSTÂNCIA (não constitui limite global distribuído em serverless).
 */
function createRateLimiter(options = {}) {
  const name = options.name || 'default';
  const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0 ? options.windowMs : 60 * 1000;
  const max = Number.isInteger(options.max) && options.max > 0 ? options.max : 30;
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : 1000;
  const message = options.message || 'Muitas requisições. Tente novamente em instantes.';
  const extraResponseFields = (options.extraResponseFields && typeof options.extraResponseFields === 'object')
    ? options.extraResponseFields
    : {};
  const keyGenerator = typeof options.keyGenerator === 'function' ? options.keyGenerator : null;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const hasExplicitVercelFlag = typeof options.isVercel === 'boolean';

  const store = new Map();

  function rateLimiterMiddleware(req, res, next) {
    const currentTime = now();
    const key = keyGenerator
      ? keyGenerator(req)
      : resolveClientIp(req, hasExplicitVercelFlag ? { isVercel: options.isVercel } : undefined);

    let entry = store.get(key);
    if (!entry || currentTime >= entry.resetAt) {
      if (!entry) {
        pruneAndEnsureCapacity(store, maxEntries, currentTime);
      }
      entry = {
        count: 1,
        resetAt: currentTime + windowMs
      };
      store.set(key, entry);
    } else {
      entry.count += 1;
    }

    const remaining = Math.max(0, max - entry.count);
    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(remaining));
    res.set('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000));
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        sucesso: false,
        erro: message,
        codigo: 'RATE_LIMITED',
        retryAfter,
        ...extraResponseFields
      });
    }

    return next();
  }

  rateLimiterMiddleware.store = store;
  rateLimiterMiddleware.reset = () => store.clear();
  rateLimiterMiddleware.config = { name, windowMs, max, maxEntries };

  return rateLimiterMiddleware;
}

function createAuthFailureGuard(authMiddleware, options = {}) {
  const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0 ? options.windowMs : 15 * 60 * 1000;
  const max = Number.isInteger(options.max) && options.max > 0 ? options.max : 10;
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : 500;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const hasExplicitVercelFlag = typeof options.isVercel === 'boolean';

  const store = new Map();

  function authFailureGuardMiddleware(req, res, next) {
    const currentTime = now();
    const key = resolveClientIp(req, hasExplicitVercelFlag ? { isVercel: options.isVercel } : undefined);
    const existing = store.get(key);

    if (existing && currentTime < existing.resetAt && existing.count >= max) {
      const retryAfter = Math.max(1, Math.ceil((existing.resetAt - currentTime) / 1000));
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        sucesso: false,
        erro: 'Muitas tentativas de autenticação inválidas. Tente novamente mais tarde.',
        codigo: 'AUTH_RATE_LIMITED',
        retryAfter
      });
    }

    let recorded = false;
    const origEnd = res.end.bind(res);
    res.end = function wrappedEnd(...args) {
      if (!recorded && res.statusCode === 401) {
        recorded = true;
        const ts = now();
        const current = store.get(key);
        if (!current || ts >= current.resetAt) {
          if (!current) {
            pruneAndEnsureCapacity(store, maxEntries, ts);
          }
          store.set(key, { count: 1, resetAt: ts + windowMs });
        } else {
          current.count += 1;
        }
      }
      return origEnd(...args);
    };

    return authMiddleware(req, res, (...nextArgs) => {
      res.end = origEnd;
      return next(...nextArgs);
    });
  }

  authFailureGuardMiddleware.store = store;
  authFailureGuardMiddleware.reset = () => store.clear();
  authFailureGuardMiddleware.config = { windowMs, max, maxEntries };

  return authFailureGuardMiddleware;
}

module.exports = {
  normalizeIp,
  parseRightmostValidIp,
  resolveClientIp,
  createRateLimiter,
  createAuthFailureGuard
};
