/**
 * Cloudflare Pages Function
 * GET /api/callback
 *
 * Conclui o fluxo OAuth do GitHub para o Decap CMS com validação de state em tempo constante,
 * troca segura do código e handshake postMessage restrito à origem https://achadocerto.vip.
 */

const ALLOWED_ORIGIN = 'https://achadocerto.vip';
const REDIRECT_URI = 'https://achadocerto.vip/api/callback';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_FETCH_TIMEOUT_MS = 10000;
const STATE_COOKIE_NAME = '__Secure-oauth_state';
const EXPIRE_STATE_COOKIE =
  '__Secure-oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/callback; Max-Age=0';
const ERROR_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const STATE_HEX_REGEX = /^[0-9a-f]{64}$/;
const CODE_REGEX = /^[A-Za-z0-9._~-]{4,256}$/;

function generateRandomHex(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function parseCookieValue(cookieHeader, targetName) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return null;
  const parts = cookieHeader.split(';');
  const matches = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i].trim();
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name === targetName) {
      matches.push(part.slice(eqIndex + 1).trim());
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bufA.length; i += 1) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function baseSecurityHeaders(extraHeaders = {}) {
  const headers = new Headers({
    'Set-Cookie': EXPIRE_STATE_COOKIE,
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    'Pragma': 'no-cache',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
  });
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  return headers;
}

function errorResponse(status, message, extraHeaders = {}) {
  const headers = baseSecurityHeaders({
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Security-Policy': ERROR_CSP,
    ...extraHeaders,
  });
  return new Response(message, { status, headers });
}

export async function onRequestGet(context) {
  const method = context?.request?.method || 'GET';
  if (method !== 'GET') {
    return errorResponse(405, 'Method Not Allowed', { Allow: 'GET' });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(context.request.url);
  } catch {
    return errorResponse(400, 'Invalid authorization request');
  }

  const code = parsedUrl.searchParams.get('code');
  const state = parsedUrl.searchParams.get('state');
  const cookieHeader = context?.request?.headers?.get?.('cookie') || '';
  const cookieState = parseCookieValue(cookieHeader, STATE_COOKIE_NAME);

  if (
    typeof code !== 'string' ||
    !CODE_REGEX.test(code) ||
    typeof state !== 'string' ||
    !STATE_HEX_REGEX.test(state) ||
    typeof cookieState !== 'string' ||
    !STATE_HEX_REGEX.test(cookieState) ||
    !constantTimeEqual(state, cookieState)
  ) {
    return errorResponse(400, 'Invalid authorization request');
  }

  const rawClientId = context?.env?.GITHUB_CLIENT_ID;
  const rawClientSecret = context?.env?.GITHUB_CLIENT_SECRET;
  const clientId = typeof rawClientId === 'string' ? rawClientId.trim() : '';
  const clientSecret = typeof rawClientSecret === 'string' ? rawClientSecret.trim() : '';

  if (!clientId || !clientSecret) {
    return errorResponse(500, 'Authentication service unavailable');
  }

  let accessToken = '';
  const abortController = typeof AbortController === 'function' ? new AbortController() : null;
  const timeoutId = abortController
    ? setTimeout(() => abortController.abort(), GITHUB_FETCH_TIMEOUT_MS)
    : null;
  try {
    const fetchOptions = {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: REDIRECT_URI,
      }),
    };
    if (abortController) {
      fetchOptions.signal = abortController.signal;
    }

    const tokenResponse = await fetch(GITHUB_TOKEN_URL, fetchOptions);

    if (!tokenResponse.ok) {
      return errorResponse(502, 'Authentication failed');
    }

    const data = await tokenResponse.json();
    if (
      !data ||
      typeof data !== 'object' ||
      data.error ||
      typeof data.access_token !== 'string' ||
      data.access_token.trim().length === 0
    ) {
      return errorResponse(502, 'Authentication failed');
    }

    accessToken = data.access_token;
  } catch {
    return errorResponse(502, 'Authentication failed');
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }

  try {
    const nonce = generateRandomHex(16);
    const successMessage =
      'authorization:github:success:' +
      JSON.stringify({
        token: accessToken,
        provider: 'github',
      });

    const serializedOrigin = safeJsonForScript(ALLOWED_ORIGIN);
    const serializedPayload = safeJsonForScript(successMessage);

    const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>Autenticando...</title>
</head>
<body>
  <p id="status">Concluindo autenticação...</p>
  <script nonce="${nonce}">
    (function() {
      var ALLOWED_ORIGIN = ${serializedOrigin};
      var HANDSHAKE_MESSAGE = 'authorizing:github';
      var SUCCESS_PAYLOAD = ${serializedPayload};
      var sent = false;

      function setStatus(text) {
        if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
          var el = document.getElementById('status');
          if (el) el.textContent = text;
        }
      }

      if (typeof window === 'undefined' || !window.opener || window.opener.closed) {
        setStatus('Janela principal indisponível. Feche esta aba e tente novamente.');
        return;
      }

      function receiveMessage(event) {
        if (sent) return;
        if (!event || event.origin !== ALLOWED_ORIGIN) return;
        if (event.source !== window.opener) return;
        if (event.data !== HANDSHAKE_MESSAGE) return;
        if (!window.opener || window.opener.closed) {
          sent = true;
          window.removeEventListener('message', receiveMessage, false);
          setStatus('Janela principal fechada antes de concluir a autenticação.');
          return;
        }

        sent = true;
        window.removeEventListener('message', receiveMessage, false);
        try {
          window.opener.postMessage(SUCCESS_PAYLOAD, ALLOWED_ORIGIN);
        } catch {
          setStatus('Não foi possível transmitir a autenticação à janela principal.');
        }
      }

      window.addEventListener('message', receiveMessage, false);
      try {
        window.opener.postMessage(HANDSHAKE_MESSAGE, ALLOWED_ORIGIN);
      } catch {
        window.removeEventListener('message', receiveMessage, false);
        setStatus('Janela principal indisponível. Feche esta aba e tente novamente.');
      }
    })();
  </script>
</body>
</html>`;

    const headers = baseSecurityHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    });

    return new Response(html, {
      status: 200,
      headers,
    });
  } catch {
    return errorResponse(500, 'Authentication failed');
  }
}

export async function onRequest(context) {
  const method = context?.request?.method || 'GET';
  if (method !== 'GET') {
    return errorResponse(405, 'Method Not Allowed', { Allow: 'GET' });
  }
  return onRequestGet(context);
}
