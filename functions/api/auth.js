/**
 * Cloudflare Pages Function
 * GET /api/auth
 *
 * Inicia o fluxo OAuth do GitHub para o Decap CMS com proteção contra CSRF (state + cookie HttpOnly)
 * e defesa em profundidade contra abertura cross-site.
 */

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const REDIRECT_URI = 'https://achadocerto.vip/api/callback';
const OAUTH_SCOPE = 'repo read:user';
const STATE_COOKIE_NAME = '__Secure-oauth_state';
const STATE_MAX_AGE_SECONDS = 300;

const NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
});

function generateRandomHex(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function buildTextResponse(status, message, extraHeaders = {}) {
  const headers = new Headers(NO_STORE_HEADERS);
  headers.set('Content-Type', 'text/plain; charset=utf-8');
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  return new Response(message, { status, headers });
}

export async function onRequestGet(context) {
  const method = context?.request?.method || 'GET';
  if (method !== 'GET') {
    return buildTextResponse(405, 'Method Not Allowed', { Allow: 'GET' });
  }

  const secFetchSite = context?.request?.headers?.get?.('sec-fetch-site');
  if (typeof secFetchSite === 'string' && secFetchSite.trim().toLowerCase() === 'cross-site') {
    return buildTextResponse(403, 'Forbidden');
  }

  const rawClientId = context?.env?.GITHUB_CLIENT_ID;
  const clientId = typeof rawClientId === 'string' ? rawClientId.trim() : '';
  if (!clientId) {
    return buildTextResponse(500, 'Authentication service unavailable');
  }

  const state = generateRandomHex(32);

  const authUrl = new URL(GITHUB_AUTHORIZE_URL);
  authUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: OAUTH_SCOPE,
    state,
  }).toString();

  const headers = new Headers(NO_STORE_HEADERS);
  headers.set('Location', authUrl.toString());
  headers.set(
    'Set-Cookie',
    `${STATE_COOKIE_NAME}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/api/callback; Max-Age=${STATE_MAX_AGE_SECONDS}`
  );

  return new Response(null, {
    status: 302,
    headers,
  });
}

export async function onRequest(context) {
  const method = context?.request?.method || 'GET';
  if (method !== 'GET') {
    return buildTextResponse(405, 'Method Not Allowed', { Allow: 'GET' });
  }
  return onRequestGet(context);
}
