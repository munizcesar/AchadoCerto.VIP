import assert from 'node:assert/strict';
import vm from 'node:vm';

import {
  onRequestGet as authOnGet,
  onRequest as authOnRequest,
} from '../functions/api/auth.js';
import {
  onRequestGet as callbackOnGet,
  onRequest as callbackOnRequest,
} from '../functions/api/callback.js';

const EXPECTED_ORIGIN = 'https://achadocerto.vip';
const EXPECTED_REDIRECT_URI = 'https://achadocerto.vip/api/callback';
const GITHUB_TOKEN_ENDPOINT = 'https://github.com/login/oauth/access_token';
const VALID_CLIENT_ID = 'CANARY_CLIENT_ID_12345';
const VALID_CLIENT_SECRET = 'CANARY_CLIENT_SECRET_ABCDE';
const VALID_STATE_A = 'a'.repeat(64);
const VALID_CODE = 'oauth_code_1234567890';

let totalFetchCalls = 0;
let realExternalFetchCalls = 0;
let activeFetchMock = null;

const originalFetch = globalThis.fetch;

globalThis.fetch = async (url, options) => {
  totalFetchCalls += 1;
  if (String(url) !== GITHUB_TOKEN_ENDPOINT || typeof activeFetchMock !== 'function') {
    realExternalFetchCalls += 1;
    throw new Error(`Chamada fetch inesperada ou não autorizada no teste: ${String(url)}`);
  }
  return activeFetchMock(url, options);
};

function makeAuthRequest(headers = {}, method = 'GET') {
  return new Request(`${EXPECTED_ORIGIN}/api/auth`, { method, headers });
}

function makeCallbackRequest({ query = '', cookie = '', method = 'GET' } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const suffix = query ? `?${query}` : '';
  return new Request(`${EXPECTED_ORIGIN}/api/callback${suffix}`, { method, headers });
}

function assertExpiredStateCookie(res) {
  const setCookie = res.headers.get('set-cookie') || '';
  assert.ok(setCookie.startsWith('__Secure-oauth_state=;'), `Cookie deve ser limpo: ${setCookie}`);
  assert.ok(setCookie.includes('HttpOnly'), 'Cookie expirado deve conter HttpOnly');
  assert.ok(setCookie.includes('Secure'), 'Cookie expirado deve conter Secure');
  assert.ok(setCookie.includes('SameSite=Lax'), 'Cookie expirado deve conter SameSite=Lax');
  assert.ok(setCookie.includes('Path=/api/callback'), 'Cookie expirado deve conter Path=/api/callback');
  assert.ok(setCookie.includes('Max-Age=0'), 'Cookie expirado deve conter Max-Age=0');
  assert.equal(res.headers.get('cross-origin-opener-policy'), null, 'COOP não deve ser definido');
}

function assertErrorSecurityHeaders(res) {
  assertExpiredStateCookie(res);
  const csp = res.headers.get('content-security-policy') || '';
  assert.ok(csp.includes("default-src 'none'"), `CSP de erro deve conter default-src 'none': ${csp}`);
  assert.ok(csp.includes("frame-ancestors 'none'"), `CSP de erro deve conter frame-ancestors 'none': ${csp}`);
  assert.equal(csp.includes('unsafe-inline'), false, 'CSP de erro não pode conter unsafe-inline');
  assert.equal(res.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');
  assert.equal(res.headers.get('pragma'), 'no-cache');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
}

function assertNoSensitiveLeak(text, extras = []) {
  const forbidden = [
    VALID_CLIENT_ID,
    VALID_CLIENT_SECRET,
    'GITHUB_CLIENT_ID',
    'GITHUB_CLIENT_SECRET',
    'raw_github_error_detail',
    'internal_exception_stack',
    ...extras,
  ];
  for (const term of forbidden) {
    assert.equal(text.includes(term), false, `Resposta vazou informação proibida: ${term}`);
  }
}

function extractInlineScript(html) {
  const matches = [...html.matchAll(/<script\s+nonce="([0-9a-f]+)"\s*>([\s\S]*?)<\/script>/g)];
  assert.equal(matches.length, 1, 'HTML deve conter exatamente uma tag <script nonce="...">');
  return {
    nonce: matches[0][1],
    scriptCode: matches[0][2],
  };
}

function executePopupScript(html, { openerMode = 'valid', openerClosedAfterHandshake = false } = {}) {
  const { scriptCode } = extractInlineScript(html);
  const listeners = new Set();
  const removedListeners = [];
  const postedToOpener = [];
  let statusText = '';

  const openerObject =
    openerMode === 'null'
      ? null
      : {
          closed: openerMode === 'closed',
          postMessage(data, targetOrigin) {
            postedToOpener.push({ data, targetOrigin });
          },
        };

  const windowObj = {
    opener: openerObject,
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') {
        listeners.delete(fn);
        removedListeners.push(fn);
      }
    },
  };

  const context = {
    window: windowObj,
    document: {
      getElementById(id) {
        if (id !== 'status') return null;
        return {
          get textContent() {
            return statusText;
          },
          set textContent(v) {
            statusText = String(v);
          },
        };
      },
    },
  };

  vm.createContext(context);
  vm.runInContext(scriptCode, context, { timeout: 1000 });

  function dispatchMessage(event) {
    if (openerClosedAfterHandshake && openerObject) {
      openerObject.closed = true;
    }
    for (const fn of [...listeners]) {
      fn(event);
    }
  }

  return {
    openerObject,
    postedToOpener,
    listeners,
    removedListeners,
    dispatchMessage,
    getStatusText: () => statusText,
  };
}

try {
  // 1, 2, 3, 5: GET /api/auth com state aleatório único, URL/parâmetros exatos, cookie completo e ausência de Sec-Fetch-Site
  let state1 = '';
  let state2 = '';
  {
    const env = { GITHUB_CLIENT_ID: VALID_CLIENT_ID };
    const res1 = await authOnGet({ request: makeAuthRequest(), env });
    assert.equal(res1.status, 302, 'Caso 1/5: GET /api/auth sem Sec-Fetch-Site deve retornar 302');

    const location1 = res1.headers.get('location');
    assert.ok(location1, 'Location deve estar presente');
    const url1 = new URL(location1);
    assert.equal(`${url1.origin}${url1.pathname}`, 'https://github.com/login/oauth/authorize');
    assert.equal(url1.searchParams.get('client_id'), VALID_CLIENT_ID);
    assert.equal(url1.searchParams.get('redirect_uri'), EXPECTED_REDIRECT_URI);
    assert.equal(url1.searchParams.get('scope'), 'repo read:user');

    state1 = url1.searchParams.get('state') || '';
    assert.match(state1, /^[0-9a-f]{64}$/, 'Caso 1: state deve ter 64 chars hex (32 bytes)');

    const setCookie1 = res1.headers.get('set-cookie') || '';
    assert.ok(setCookie1.includes(`__Secure-oauth_state=${state1}`), 'Caso 3: cookie deve conter o state gerado');
    assert.ok(setCookie1.includes('HttpOnly'), 'Caso 3: cookie deve ter HttpOnly');
    assert.ok(setCookie1.includes('Secure'), 'Caso 3: cookie deve ter Secure');
    assert.ok(setCookie1.includes('SameSite=Lax'), 'Caso 3: cookie deve ter SameSite=Lax');
    assert.ok(setCookie1.includes('Path=/api/callback'), 'Caso 3: cookie deve ter Path=/api/callback');
    assert.ok(setCookie1.includes('Max-Age=300'), 'Caso 3: cookie deve ter Max-Age=300');
    assert.ok((res1.headers.get('cache-control') || '').includes('no-store'), 'auth.js deve incluir Cache-Control: no-store');

    const res2 = await authOnGet({ request: makeAuthRequest({ 'Sec-Fetch-Site': 'same-origin' }), env });
    assert.equal(res2.status, 302);
    state2 = new URL(res2.headers.get('location')).searchParams.get('state') || '';
    assert.match(state2, /^[0-9a-f]{64}$/);
    assert.notEqual(state1, state2, 'Caso 2: duas chamadas distintas devem gerar states diferentes');
  }

  // 4: Bloqueio de Sec-Fetch-Site: cross-site
  {
    const env = { GITHUB_CLIENT_ID: VALID_CLIENT_ID };
    const res = await authOnGet({
      request: makeAuthRequest({ 'Sec-Fetch-Site': 'cross-site' }),
      env,
    });
    assert.equal(res.status, 403, 'Caso 4: Sec-Fetch-Site: cross-site deve retornar 403');
    assert.equal(res.headers.get('location'), null);
    assert.equal(res.headers.get('set-cookie'), null);
  }

  // 6: Métodos não permitidos em /api/auth e /api/callback
  {
    const env = { GITHUB_CLIENT_ID: VALID_CLIENT_ID, GITHUB_CLIENT_SECRET: VALID_CLIENT_SECRET };
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const authRes = await authOnRequest({ request: makeAuthRequest({}, method), env });
      assert.equal(authRes.status, 405, `Caso 6: /api/auth ${method} deve retornar 405`);
      assert.equal(authRes.headers.get('allow'), 'GET');

      const cbRes = await callbackOnRequest({
        request: makeCallbackRequest({
          query: `code=${VALID_CODE}&state=${VALID_STATE_A}`,
          cookie: `__Secure-oauth_state=${VALID_STATE_A}`,
          method,
        }),
        env,
      });
      assert.equal(cbRes.status, 405, `Caso 6: /api/callback ${method} deve retornar 405`);
      assert.equal(cbRes.headers.get('allow'), 'GET');
      assertErrorSecurityHeaders(cbRes);
    }
  }

  // 7: Ausência de configuração OAuth sem vazamento de detalhes (e zero fetch)
  {
    const fetchBefore = totalFetchCalls;
    const authRes = await authOnGet({ request: makeAuthRequest(), env: {} });
    assert.equal(authRes.status, 500, 'Caso 7: /api/auth sem GITHUB_CLIENT_ID deve retornar 500');
    assertNoSensitiveLeak(await authRes.text());

    const cbRes = await callbackOnGet({
      request: makeCallbackRequest({
        query: `code=${VALID_CODE}&state=${VALID_STATE_A}`,
        cookie: `__Secure-oauth_state=${VALID_STATE_A}`,
      }),
      env: { GITHUB_CLIENT_ID: VALID_CLIENT_ID },
    });
    assert.equal(cbRes.status, 500, 'Caso 7: /api/callback sem GITHUB_CLIENT_SECRET deve retornar 500');
    assertErrorSecurityHeaders(cbRes);
    assertNoSensitiveLeak(await cbRes.text());
    assert.equal(totalFetchCalls, fetchBefore, 'Caso 12: falta de config não deve chamar fetch');
  }

  // 8, 9, 10, 11, 12, 13, 32, 33: Validação inicial do callback (sem code, sem state, sem cookie, state divergente/não-hex/longo, cookies duplicados)
  {
    const env = { GITHUB_CLIENT_ID: VALID_CLIENT_ID, GITHUB_CLIENT_SECRET: VALID_CLIENT_SECRET };
    const fetchBefore = totalFetchCalls;

    const invalidCases = [
      { label: '8: sem code', query: `state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` },
      { label: '9: sem state', query: `code=${VALID_CODE}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` },
      { label: '10: sem cookie', query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: '' },
      { label: '11a: state divergente', query: `code=${VALID_CODE}&state=${'b'.repeat(64)}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` },
      { label: '11b: state muito longo', query: `code=${VALID_CODE}&state=${'a'.repeat(512)}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` },
      { label: '11c: code inválido/muito longo', query: `code=${'x'.repeat(300)}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` },
      { label: '32a: cookies duplicados iguais', query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}; __Secure-oauth_state=${VALID_STATE_A}` },
      { label: '32b: cookies duplicados diferentes', query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `theme=dark; __Secure-oauth_state=${'b'.repeat(64)}; __Secure-oauth_state=${VALID_STATE_A}` },
      { label: '33a: state 64 chars não-hex minúsculo', query: `code=${VALID_CODE}&state=${'g'.repeat(64)}`, cookie: `__Secure-oauth_state=${'g'.repeat(64)}` },
      { label: '33b: state 64 chars hex maiúsculo inválido', query: `code=${VALID_CODE}&state=${'A'.repeat(64)}`, cookie: `__Secure-oauth_state=${'A'.repeat(64)}` },
    ];

    for (const c of invalidCases) {
      const res = await callbackOnGet({
        request: makeCallbackRequest({ query: c.query, cookie: c.cookie }),
        env,
      });
      assert.equal(res.status, 400, `Caso ${c.label} deve retornar 400`);
      assertErrorSecurityHeaders(res);
      assertNoSensitiveLeak(await res.text());
    }

    assert.equal(totalFetchCalls, fetchBefore, 'Caso 12: nenhum caso inválido deve executar fetch');
  }

  // 14, 15, 16: Troca simulada de código, respostas GitHub inválidas e ausência de vazamentos
  {
    const env = { GITHUB_CLIENT_ID: VALID_CLIENT_ID, GITHUB_CLIENT_SECRET: VALID_CLIENT_SECRET };
    const canaryToken = 'gho_CANARY_TOKEN_99999';

    // Caso 15a: erro HTTP do GitHub
    activeFetchMock = async () =>
      new Response(JSON.stringify({ error: 'bad_verification_code', error_description: 'raw_github_error_detail' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    const resHttpErr = await callbackOnGet({
      request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
      env,
    });
    assert.equal(resHttpErr.status, 502, 'Caso 15a: erro HTTP do GitHub deve retornar 502');
    assertErrorSecurityHeaders(resHttpErr);
    assertNoSensitiveLeak(await resHttpErr.text(), [canaryToken]);

    // Caso 15b: HTTP 200 mas payload com error
    activeFetchMock = async () =>
      new Response(JSON.stringify({ error: 'incorrect_client_credentials', error_description: 'raw_github_error_detail' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const resOauthErr = await callbackOnGet({
      request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
      env,
    });
    assert.equal(resOauthErr.status, 502, 'Caso 15b: data.error deve retornar 502');
    assertErrorSecurityHeaders(resOauthErr);
    assertNoSensitiveLeak(await resOauthErr.text(), [canaryToken]);

    // Caso 15c: HTTP 200 mas sem access_token
    activeFetchMock = async () =>
      new Response(JSON.stringify({ token_type: 'bearer', scope: 'repo' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const resNoToken = await callbackOnGet({
      request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
      env,
    });
    assert.equal(resNoToken.status, 502, 'Caso 15c: ausência de access_token deve retornar 502');
    assertErrorSecurityHeaders(resNoToken);
    assertNoSensitiveLeak(await resNoToken.text(), [canaryToken]);

    // Caso 15d: exceção de rede
    activeFetchMock = async () => {
      throw new Error('internal_exception_stack');
    };
    const resNetErr = await callbackOnGet({
      request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
      env,
    });
    assert.equal(resNetErr.status, 502, 'Caso 15d: erro de rede deve retornar 502');
    assertErrorSecurityHeaders(resNetErr);
    assertNoSensitiveLeak(await resNetErr.text(), [canaryToken]);

    // Caso 26: HTTP 200 do GitHub com JSON malformado
    activeFetchMock = async () =>
      new Response('<html>not-json-payload</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    const resBadJson = await callbackOnGet({
      request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
      env,
    });
    assert.equal(resBadJson.status, 502, 'Caso 26: HTTP 200 com JSON malformado deve retornar 502');
    assertErrorSecurityHeaders(resBadJson);
    assertNoSensitiveLeak(await resBadJson.text(), [canaryToken]);

    // Caso 27: access_token contendo apenas espaços
    activeFetchMock = async () =>
      new Response(JSON.stringify({ access_token: '   \t\n  ', token_type: 'bearer' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const resBlankToken = await callbackOnGet({
      request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
      env,
    });
    assert.equal(resBlankToken.status, 502, 'Caso 27: access_token em branco deve retornar 502');
    assertErrorSecurityHeaders(resBlankToken);
    assertNoSensitiveLeak(await resBlankToken.text(), [canaryToken]);

    // Caso 28: access_token com tipo inválido (número e objeto)
    for (const badTokenValue of [12345, { value: 'abc' }, true]) {
      activeFetchMock = async () =>
        new Response(JSON.stringify({ access_token: badTokenValue, token_type: 'bearer' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      const resTypeToken = await callbackOnGet({
        request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
        env,
      });
      assert.equal(resTypeToken.status, 502, 'Caso 28: access_token não string deve retornar 502');
      assertErrorSecurityHeaders(resTypeToken);
      assertNoSensitiveLeak(await resTypeToken.text(), [canaryToken]);
    }

    // Caso 29: timeout explícito aborta fetch pendente e retorna 502 com cookie expirado e CSP
    {
      let observedAborted = false;
      const origSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (fn, delay, ...args) =>
        origSetTimeout(fn, delay === 10000 ? 5 : delay, ...args);

      try {
        activeFetchMock = async (_url, options) =>
          new Promise((_resolve, reject) => {
            assert.ok(options.signal instanceof AbortSignal, 'fetch deve receber AbortSignal');
            options.signal.addEventListener('abort', () => {
              observedAborted = true;
              reject(new Error('Request aborted by timeout'));
            });
          });

        const resTimeout = await callbackOnGet({
          request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
          env,
        });
        assert.equal(observedAborted, true, 'Caso 29: AbortController deve abortar a chamada no timeout');
        assert.equal(resTimeout.status, 502, 'Caso 29: timeout deve retornar 502');
        assertErrorSecurityHeaders(resTimeout);
        assertNoSensitiveLeak(await resTimeout.text(), ['Request aborted by timeout', canaryToken]);
      } finally {
        globalThis.setTimeout = origSetTimeout;
      }
    }

    // Caso 30: falha inesperada durante a construção da resposta de sucesso retorna 500 genérico sem vazar token
    {
      const origGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
      globalThis.crypto.getRandomValues = () => {
        throw new Error(`unexpected_post_exchange_error_${canaryToken}`);
      };
      activeFetchMock = async () =>
        new Response(JSON.stringify({ access_token: canaryToken, token_type: 'bearer' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      try {
        const resPostErr = await callbackOnGet({
          request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
          env,
        });
        assert.equal(resPostErr.status, 500, 'Caso 30: erro inesperado pós-troca deve retornar 500 genérico');
        assertErrorSecurityHeaders(resPostErr);
        assertNoSensitiveLeak(await resPostErr.text(), ['unexpected_post_exchange_error', canaryToken]);
      } finally {
        globalThis.crypto.getRandomValues = origGetRandomValues;
      }
    }

    activeFetchMock = null;
  }

  // 14, 17, 18, 19, 20, 21, 22, 23, 24, 25, 31, 34, 35, 36, 37: Sucesso + cookies múltiplos + headers ao GitHub + CSP/nonce + simulação em node:vm
  {
    const env = { GITHUB_CLIENT_ID: VALID_CLIENT_ID, GITHUB_CLIENT_SECRET: VALID_CLIENT_SECRET };
    const dangerousCanaryToken = 'gho_CANARY_</script><img src=x>&\u2028\u2029_END';
    let capturedTokenRequest = null;

    activeFetchMock = async (url, options) => {
      capturedTokenRequest = {
        url: String(url),
        method: options.method,
        headers: options.headers,
        hasAbortSignal: options.signal instanceof AbortSignal,
        body: JSON.parse(options.body),
      };
      return new Response(JSON.stringify({ access_token: dangerousCanaryToken, token_type: 'bearer', scope: 'repo read:user' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    // Caso 31: Cookie header com outros cookies legítimos além de __Secure-oauth_state
    const resA = await callbackOnGet({
      request: makeCallbackRequest({
        query: `code=${VALID_CODE}&state=${VALID_STATE_A}`,
        cookie: `theme=dark; __Secure-oauth_state=${VALID_STATE_A}; lang=pt-BR`,
      }),
      env,
    });
    const resB = await callbackOnGet({
      request: makeCallbackRequest({ query: `code=${VALID_CODE}&state=${VALID_STATE_A}`, cookie: `__Secure-oauth_state=${VALID_STATE_A}` }),
      env,
    });
    activeFetchMock = null;

    // Caso 14 e 34: redirect_uri e headers Accept / Content-Type explícitos na troca
    assert.ok(capturedTokenRequest, 'Caso 14: troca de código deve executar POST mockado');
    assert.equal(capturedTokenRequest.url, GITHUB_TOKEN_ENDPOINT);
    assert.equal(capturedTokenRequest.method, 'POST');
    assert.equal(capturedTokenRequest.headers.Accept, 'application/json', 'Caso 34: header Accept deve ser application/json');
    assert.equal(
      capturedTokenRequest.headers['Content-Type'],
      'application/json',
      'Caso 34: header Content-Type deve ser application/json'
    );
    assert.equal(capturedTokenRequest.hasAbortSignal, true, 'Caso 34: AbortSignal deve estar anexado ao fetch');
    assert.equal(capturedTokenRequest.body.client_id, VALID_CLIENT_ID);
    assert.equal(capturedTokenRequest.body.client_secret, VALID_CLIENT_SECRET);
    assert.equal(capturedTokenRequest.body.code, VALID_CODE);
    assert.equal(capturedTokenRequest.body.redirect_uri, EXPECTED_REDIRECT_URI);

    // Caso 13, 18, 19: status, cookie expirado, anti-cache, segurança e ausência de COOP
    assert.equal(resA.status, 200);
    assertExpiredStateCookie(resA);
    assert.equal(resA.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');
    assert.equal(resA.headers.get('pragma'), 'no-cache');
    assert.equal(resA.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(resA.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(resA.headers.get('x-frame-options'), 'DENY');
    assert.equal(resA.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
    assert.equal(resA.headers.get('cross-origin-opener-policy'), null);

    // Caso 17: CSP restritiva e nonce único correspondente
    const htmlA = await resA.text();
    const htmlB = await resB.text();
    const { nonce: nonceA, scriptCode: scriptA } = extractInlineScript(htmlA);
    const { nonce: nonceB } = extractInlineScript(htmlB);
    assert.notEqual(nonceA, nonceB, 'Caso 17: nonces devem ser únicos por resposta');

    const cspA = resA.headers.get('content-security-policy') || '';
    assert.ok(cspA.includes(`script-src 'nonce-${nonceA}'`), 'Caso 17: CSP deve autorizar o mesmo nonce');
    assert.ok(cspA.includes("default-src 'none'"));
    assert.ok(cspA.includes("base-uri 'none'"));
    assert.ok(cspA.includes("form-action 'none'"));
    assert.ok(cspA.includes("frame-ancestors 'none'"));
    assert.equal(cspA.includes('unsafe-inline'), false, 'Caso 17: CSP não pode permitir unsafe-inline');

    // Caso 20: ausência de '*' e de reflexão de event.origin
    assert.equal(scriptA.includes("'*'"), false, 'Caso 20: script não pode usar targetOrigin "*"');
    assert.equal(scriptA.includes('e.origin'), false, 'Caso 20: script não pode refletir e.origin');
    assert.equal(scriptA.includes('event.origin)'), false, 'Caso 20: script não pode enviar para event.origin');

    // Caso 21: serialização segura contra breakout </script> e U+2028/U+2029
    assert.equal(htmlA.includes('</script><img'), false, 'Caso 21: </script> no token deve ser escapado');
    assert.equal(htmlA.includes('\u2028'), false, 'Caso 21: U+2028 literal deve ser escapado');
    assert.equal(htmlA.includes('\u2029'), false, 'Caso 21: U+2029 literal deve ser escapado');
    assert.ok(scriptA.includes('\\u003c/script\\u003e'), 'Caso 21: < e > devem ser escapados em \\u003c/\\u003e');

    // Casos 22, 23, 24: Simulação completa em node:vm
    const sim = executePopupScript(htmlA, { openerMode: 'valid' });
    assert.deepEqual(
      sim.postedToOpener,
      [{ data: 'authorizing:github', targetOrigin: EXPECTED_ORIGIN }],
      'Caso 22: sinal inicial deve ir somente para https://achadocerto.vip'
    );
    assert.equal(sim.listeners.size, 1);

    const foreignWindow = { postMessage() {} };
    // Mensagem de origem inválida (mesmo source correto)
    sim.dispatchMessage({ origin: 'https://evil.example', source: sim.openerObject, data: 'authorizing:github' });
    // Mensagem de janela diferente (mesma origin correta)
    sim.dispatchMessage({ origin: EXPECTED_ORIGIN, source: foreignWindow, data: 'authorizing:github' });
    // Mensagem com data inválida (origin e source corretos)
    sim.dispatchMessage({ origin: EXPECTED_ORIGIN, source: sim.openerObject, data: 'arbitrary:payload' });

    assert.equal(sim.postedToOpener.length, 1, 'Caso 22: mensagens inválidas não podem disparar envio do token');
    assert.equal(sim.listeners.size, 1);

    // Primeira mensagem legítima -> envia token exatamente uma vez e remove listener
    sim.dispatchMessage({ origin: EXPECTED_ORIGIN, source: sim.openerObject, data: 'authorizing:github' });
    assert.equal(sim.postedToOpener.length, 2, 'Caso 23: deve enviar o token após handshake válido');
    assert.equal(sim.listeners.size, 0, 'Caso 24: listener deve ser removido após envio válido');
    assert.equal(sim.removedListeners.length, 1, 'Caso 24: removeEventListener deve ser chamado');

    // Mensagem legítima repetida -> ignorada
    sim.dispatchMessage({ origin: EXPECTED_ORIGIN, source: sim.openerObject, data: 'authorizing:github' });
    assert.equal(sim.postedToOpener.length, 2, 'Caso 23: mensagens repetidas não podem reenviar o token');

    const tokenMsg = sim.postedToOpener[1];
    assert.equal(tokenMsg.targetOrigin, EXPECTED_ORIGIN);
    assert.ok(tokenMsg.data.startsWith('authorization:github:success:'));
    const parsedSuccess = JSON.parse(tokenMsg.data.slice('authorization:github:success:'.length));
    assert.deepEqual(parsedSuccess, { token: dangerousCanaryToken, provider: 'github' });

    // Caso 25: ausência de window.opener e opener fechado sem exceções
    const simNoOpener = executePopupScript(htmlA, { openerMode: 'null' });
    assert.equal(simNoOpener.postedToOpener.length, 0);
    assert.equal(simNoOpener.listeners.size, 0);
    assert.ok(simNoOpener.getStatusText().length > 0);

    const simClosedOpener = executePopupScript(htmlA, { openerMode: 'closed' });
    assert.equal(simClosedOpener.postedToOpener.length, 0);
    assert.equal(simClosedOpener.listeners.size, 0);
    assert.ok(simClosedOpener.getStatusText().length > 0);

    // Caso 35: janela opener fechada DEPOIS do handshake inicial, antes do envio do token
    const simClosedAfterHandshake = executePopupScript(htmlA, {
      openerMode: 'valid',
      openerClosedAfterHandshake: true,
    });
    assert.deepEqual(
      simClosedAfterHandshake.postedToOpener,
      [{ data: 'authorizing:github', targetOrigin: EXPECTED_ORIGIN }],
      'Caso 35: apenas o handshake inicial deve ter ocorrido antes do fechamento'
    );
    simClosedAfterHandshake.dispatchMessage({
      origin: EXPECTED_ORIGIN,
      source: simClosedAfterHandshake.openerObject,
      data: 'authorizing:github',
    });
    assert.equal(
      simClosedAfterHandshake.postedToOpener.length,
      1,
      'Caso 35: token não pode ser enviado após opener ser fechado'
    );
    assert.equal(simClosedAfterHandshake.listeners.size, 0, 'Caso 35: listener deve ser removido após fechamento');
    assert.ok(simClosedAfterHandshake.getStatusText().length > 0);
  }

  assert.equal(realExternalFetchCalls, 0, 'Nenhuma chamada fetch externa real pode ocorrer');
  console.log(`ALL PASSED: 35/35 scenarios (all 3G/3H checks covered) | realExternalFetchCalls=${realExternalFetchCalls}`);
} finally {
  globalThis.fetch = originalFetch;
}
