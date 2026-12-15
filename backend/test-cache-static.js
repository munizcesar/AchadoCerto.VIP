const assert = require('node:assert/strict');
const http = require('node:http');

process.env.DISABLE_AFFILIATES_FILE_WRITE = 'true';

const app = require('./server');

function httpRequest(port, reqPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function runTests() {
  let passed = 0;
  const ok = name => {
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  app.adminAuthGuard.reset();
  const prevToken = process.env.ADMIN_API_TOKEN;
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();

  try {
    // 1. GET /api/cache/limpar retorna 405
    const getCache = await httpRequest(port, '/api/cache/limpar');
    assert.equal(getCache.status, 405);
    assert.equal(getCache.headers['allow'], 'POST');
    assert.equal(getCache.json?.sucesso, false);
    ok('1. GET /api/cache/limpar retorna 405 com Allow: POST');

    // 2. POST /api/cache/limpar sem token retorna 503 (sem ADMIN_API_TOKEN) e 401 (com ADMIN_API_TOKEN)
    delete process.env.ADMIN_API_TOKEN;
    const post503 = await httpRequest(port, '/api/cache/limpar', { method: 'POST' });
    assert.equal(post503.status, 503);

    process.env.ADMIN_API_TOKEN = 'token_cache_static_teste_32_chars';
    const post401 = await httpRequest(port, '/api/cache/limpar', { method: 'POST' });
    assert.equal(post401.status, 401);
    ok('2. POST /api/cache/limpar sem token retorna 503/401 conforme adminAuthGuard');

    // 3. POST /api/cache/limpar com token valido retorna 200 e limpa o cache
    const post200 = await httpRequest(port, '/api/cache/limpar', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'token_cache_static_teste_32_chars' }
    });
    assert.equal(post200.status, 200);
    assert.equal(post200.json?.sucesso, true);
    ok('3. POST /api/cache/limpar com token valido retorna 200 e limpa o cache');

    // 4. GET /package.json, arquivos sensiveis e paineis publicos retornam 404; /admin-local retorna 404 com gate desligado
    const prevAdminPanels = process.env.ENABLE_LOCAL_ADMIN_PANELS;
    delete process.env.ENABLE_LOCAL_ADMIN_PANELS;
    try {
      const pkgRoot = await httpRequest(port, '/package.json');
      assert.equal(pkgRoot.status, 404);
      const pkgBackend = await httpRequest(port, '/backend/package.json');
      assert.equal(pkgBackend.status, 404);
      const srvFile = await httpRequest(port, '/backend/server.js');
      assert.equal(srvFile.status, 404);
      const panelRoot = await httpRequest(port, '/teste.html');
      assert.equal(panelRoot.status, 404);
      const panelBackend = await httpRequest(port, '/backend/teste.html');
      assert.equal(panelBackend.status, 404);
      const panelAdminLocal = await httpRequest(port, '/admin-local/teste.html');
      assert.equal(panelAdminLocal.status, 404);
      ok('4. GET /package.json, arquivos sensiveis e paineis (publicos e /admin-local desligado) retornam 404');
    } finally {
      if (prevAdminPanels === undefined) delete process.env.ENABLE_LOCAL_ADMIN_PANELS;
      else process.env.ENABLE_LOCAL_ADMIN_PANELS = prevAdminPanels;
    }
  } finally {
    if (prevToken === undefined) delete process.env.ADMIN_API_TOKEN;
    else process.env.ADMIN_API_TOKEN = prevToken;
    app.adminAuthGuard.reset();
    await new Promise(resolve => server.close(resolve));
  }

  console.log(`\nALL PASSED: ${passed}/4 cases`);
}

runTests().catch(err => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
