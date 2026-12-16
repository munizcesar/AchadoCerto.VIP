import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import {
  onRequestPost as notifyOnPost,
  onRequest as notifyOnRequest,
} from '../functions/api/notify-telegram.js';
import {
  onRequestGet as healthOnGet,
  onRequest as healthOnRequest,
} from '../functions/api/health-telegram.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const NOTIFY_PATH = path.join(ROOT_DIR, 'functions', 'api', 'notify-telegram.js');
const HEALTH_PATH = path.join(ROOT_DIR, 'functions', 'api', 'health-telegram.js');

const CANARY_SECRETS = Object.freeze({
  TELEGRAM_TOKEN: 'CANARY_SECRET_TOKEN_XYZ',
  telegram_token: 'CANARY_SECRET_TOKEN_LOWER',
  TELEGRAM_CHAT_ID: 'CANARY_CHAT_ID_999',
  telegram_chat_id: 'CANARY_CHAT_ID_LOWER',
  SITE_URL: 'https://canary.invalid',
});

const FORBIDDEN_PATTERNS = Object.freeze([
  'CANARY_SECRET_TOKEN_XYZ',
  'CANARY_SECRET_TOKEN_LOWER',
  'CANARY_CHAT_ID_999',
  'CANARY_CHAT_ID_LOWER',
  'https://canary.invalid',
  'TELEGRAM_TOKEN',
  'telegram_token',
  'TELEGRAM_CHAT_ID',
  'telegram_chat_id',
  'SITE_URL',
  'botUsername',
  'botId',
  'DEFAULT_CHAT_ID',
  'api.telegram.org',
  'getMe',
  'sendPhoto',
  'sendMessage',
  'fetch(',
]);

function createForbiddenEnvProxy() {
  return new Proxy(CANARY_SECRETS, {
    get(_target, prop) {
      throw new Error(`Acesso proibido a env.${String(prop)} em endpoint desativado`);
    },
    has(_target, prop) {
      throw new Error(`Inspeção proibida de env.${String(prop)} em endpoint desativado`);
    },
    ownKeys() {
      throw new Error('Enumeração proibida de env em endpoint desativado');
    },
  });
}

function createUntouchedRequest(url, method) {
  return {
    url,
    method,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    json() {
      throw new Error(`request.json() não deve ser chamado em endpoint desativado (${method} ${url})`);
    },
    text() {
      throw new Error(`request.text() não deve ser chamado em endpoint desativado (${method} ${url})`);
    },
    arrayBuffer() {
      throw new Error(`request.arrayBuffer() não deve ser chamado em endpoint desativado (${method} ${url})`);
    },
    formData() {
      throw new Error(`request.formData() não deve ser chamado em endpoint desativado (${method} ${url})`);
    },
  };
}

function assertDisabledHeaders(response) {
  assert.equal(response.status, 410, `Status esperado 410, obtido ${response.status}`);
  const contentType = response.headers.get('content-type') || '';
  assert.ok(contentType.includes('application/json'), `Content-Type inesperado: ${contentType}`);

  const cacheControl = response.headers.get('cache-control') || '';
  assert.ok(cacheControl.includes('no-store'), `Cache-Control deve conter no-store: ${cacheControl}`);
  assert.equal(response.headers.get('pragma'), 'no-cache', 'Pragma: no-cache ausente');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff', 'X-Content-Type-Options: nosniff ausente');
  assert.equal(
    response.headers.get('x-robots-tag'),
    'noindex, nofollow, noarchive',
    'X-Robots-Tag esperado ausente'
  );
}

function assertNoLeakageInResponse(bodyText, response) {
  let headersDump = '';
  for (const [k, v] of response.headers.entries()) {
    headersDump += `${k}: ${v}\n`;
  }
  const combined = `${headersDump}\n${bodyText}`;
  for (const forbidden of FORBIDDEN_PATTERNS) {
    assert.equal(
      combined.includes(forbidden),
      false,
      `Vazamento/padrão proibido encontrado na resposta: ${forbidden}`
    );
  }
}

const originalFetch = globalThis.fetch;
let externalFetchCalls = 0;

globalThis.fetch = async (url) => {
  externalFetchCalls += 1;
  throw new Error(`Chamada fetch externa inesperada para ${String(url)}`);
};

try {
  const capturedResponses = [];

  // Grupo 1: POST /api/notify-telegram retorna 410 sem processar payload nem ler env
  {
    const env = createForbiddenEnvProxy();
    const cases = [
      { handler: notifyOnPost, method: 'POST', url: 'https://achadocerto.vip/api/notify-telegram' },
      { handler: notifyOnRequest, method: 'POST', url: 'https://achadocerto.vip/api/notify-telegram' },
      { handler: notifyOnRequest, method: 'GET', url: 'https://achadocerto.vip/api/notify-telegram' },
      {
        handler: notifyOnPost,
        method: 'POST',
        url: 'https://achadocerto.vip/api/notify-telegram?slug="><a href="https://evil.test">',
      },
    ];

    for (const testCase of cases) {
      const request = createUntouchedRequest(testCase.url, testCase.method);
      const res = await testCase.handler({ request, env });
      assertDisabledHeaders(res);
      const bodyText = await res.text();
      const parsed = JSON.parse(bodyText);
      assert.deepEqual(parsed, { error: 'Endpoint desativado' });
      capturedResponses.push({ bodyText, response: res });
    }

    // Também garante que mesmo uma Request real com payload malicioso retorna 410 sem efeito
    const realReq = new Request('https://achadocerto.vip/api/notify-telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '<b>Injected</b>',
        slug: 'x"><a href="https://evil.example">click</a>',
        image: 'https://evil.example/payload.jpg',
      }),
    });
    const realRes = await notifyOnPost({ request: realReq, env });
    assertDisabledHeaders(realRes);
    const realBody = await realRes.text();
    assert.deepEqual(JSON.parse(realBody), { error: 'Endpoint desativado' });
    capturedResponses.push({ bodyText: realBody, response: realRes });
  }

  // Grupo 2: GET /api/health-telegram (com e sem ?checkTelegram=1) retorna 410 sem ler env
  {
    const env = createForbiddenEnvProxy();
    const cases = [
      { handler: healthOnGet, method: 'GET', url: 'https://achadocerto.vip/api/health-telegram' },
      { handler: healthOnGet, method: 'GET', url: 'https://achadocerto.vip/api/health-telegram?checkTelegram=1' },
      { handler: healthOnGet, method: 'GET', url: 'https://achadocerto.vip/api/health-telegram?checkTelegram=true' },
      { handler: healthOnGet, method: 'GET', url: 'https://achadocerto.vip/api/health-telegram?checkTelegram=yes' },
      { handler: healthOnRequest, method: 'GET', url: 'https://achadocerto.vip/api/health-telegram?checkTelegram=1' },
      { handler: healthOnRequest, method: 'POST', url: 'https://achadocerto.vip/api/health-telegram' },
    ];

    for (const testCase of cases) {
      const request = createUntouchedRequest(testCase.url, testCase.method);
      const res = await testCase.handler({ request, env });
      assertDisabledHeaders(res);
      const bodyText = await res.text();
      const parsed = JSON.parse(bodyText);
      assert.deepEqual(parsed, { error: 'Endpoint desativado' });
      capturedResponses.push({ bodyText, response: res });
    }
  }

  // Grupo 3: Ausência de vazamento de secrets, identificadores e configurações
  {
    for (const item of capturedResponses) {
      assertNoLeakageInResponse(item.bodyText, item.response);
    }

    const notifySrc = fs.readFileSync(NOTIFY_PATH, 'utf8');
    const healthSrc = fs.readFileSync(HEALTH_PATH, 'utf8');
    for (const src of [notifySrc, healthSrc]) {
      for (const forbidden of FORBIDDEN_PATTERNS) {
        assert.equal(
          src.includes(forbidden),
          false,
          `Código desativado ainda contém referência proibida: ${forbidden}`
        );
      }
    }
  }

  // Grupo 4: Zero chamadas fetch externas ocorreram
  {
    assert.equal(
      externalFetchCalls,
      0,
      `Nenhuma chamada fetch externa pode ocorrer, mas ocorreram ${externalFetchCalls}`
    );
  }

  // Grupo 5: Preservação dos caminhos e das demais rotas do Cloudflare Functions
  {
    assert.equal(fs.existsSync(NOTIFY_PATH), true, 'functions/api/notify-telegram.js deve continuar existindo');
    assert.equal(fs.existsSync(HEALTH_PATH), true, 'functions/api/health-telegram.js deve continuar existindo');

    const oauthDiff = execFileSync(
      'git',
      ['-C', ROOT_DIR, 'diff', '--name-only', 'origin/main', '--', 'functions/api/auth.js', 'functions/api/callback.js'],
      { encoding: 'utf8' }
    ).trim();
    assert.equal(oauthDiff, '', `Rotas OAuth não devem ser alteradas, mas houve diff: ${oauthDiff}`);

    const functionsDiff = execFileSync(
      'git',
      ['-C', ROOT_DIR, 'diff', '--name-only', 'origin/main', '--', 'functions/'],
      { encoding: 'utf8' }
    )
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
      .sort();

    const allowedFunctionsDiff = new Set([
      'functions/api/health-telegram.js',
      'functions/api/notify-telegram.js',
    ]);
    const unexpectedFunctionsDiff = functionsDiff.filter(file => !allowedFunctionsDiff.has(file));
    assert.deepEqual(
      unexpectedFunctionsDiff,
      [],
      `Alterações inesperadas em functions/: ${unexpectedFunctionsDiff.join(', ')}`
    );
  }

  console.log(`ALL PASSED: 5/5 groups | externalFetchCalls=${externalFetchCalls}`);
} finally {
  globalThis.fetch = originalFetch;
}
