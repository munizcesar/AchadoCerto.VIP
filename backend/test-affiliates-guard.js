const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

process.env.DISABLE_AFFILIATES_FILE_WRITE = 'true';

const app = require('./server');

function httpRequest(port, reqPath, { method = 'GET', headers = {}, body = null, rawBody = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = rawBody !== null ? rawBody : (body !== null ? JSON.stringify(body) : null);
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders },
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
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function runTests() {
  let passed = 0;
  const ok = name => {
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  const affiliatesPath = path.join(__dirname, 'affiliates.json');
  const originalFileContent = fs.existsSync(affiliatesPath)
    ? fs.readFileSync(affiliatesPath, 'utf8')
    : null;

  app.adminAuthGuard.reset();
  const prevToken = process.env.ADMIN_API_TOKEN;
  const testToken = 'token_affiliates_guard_teste_32c';
  process.env.ADMIN_API_TOKEN = testToken;

  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const authHeaders = { 'X-Admin-Token': testToken };

  try {
    // 1. Chave __proto__ / constructor rejeitada em ambas as rotas
    const protoAdd = await httpRequest(port, '/api/afiliado/adicionar', {
      method: 'POST',
      headers: authHeaders,
      body: {
        produtoId: '__proto__',
        afiliado_url: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20',
      },
    });
    assert.equal(protoAdd.status, 400);
    assert.equal(protoAdd.json?.sucesso, false);

    const protoUpdate = await httpRequest(port, '/api/atualizar-afiliados', {
      method: 'POST',
      headers: authHeaders,
      rawBody: '{"__proto__":{"amazon":"https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20"}}',
    });
    assert.equal(protoUpdate.status, 400);
    assert.equal(protoUpdate.json?.sucesso, false);

    const ctorUpdate = await httpRequest(port, '/api/atualizar-afiliados', {
      method: 'POST',
      headers: authHeaders,
      body: {
        constructor: { amazon: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20' },
      },
    });
    assert.equal(ctorUpdate.status, 400);
    assert.equal(ctorUpdate.json?.sucesso, false);
    ok('1. Chaves perigosas (__proto__/constructor) rejeitadas com 400');

    // 2. URL inválida no meio da lista rejeita tudo sem mutação parcial em memória
    const partialAttempt = await httpRequest(port, '/api/atualizar-afiliados', {
      method: 'POST',
      headers: authHeaders,
      body: {
        'produto-valido-nao-deve-persistir': {
          amazon: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20',
        },
        'produto-com-url-invalida': {
          amazon: 'https://evil.example.com/phishing',
        },
      },
    });
    assert.equal(partialAttempt.status, 400);
    assert.equal(partialAttempt.json?.sucesso, false);

    const statsAfterFail = await httpRequest(port, '/api/afiliados/stats', {
      method: 'GET',
      headers: authHeaders,
    });
    assert.equal(statsAfterFail.status, 200);
    assert.equal(
      Boolean(statsAfterFail.json?.estatisticas?.['produto-valido-nao-deve-persistir']),
      false
    );
    ok('2. URL inválida no meio da lista aborta sem mutação parcial em memória');

    // 3. DISABLE_AFFILIATES_FILE_WRITE=true permite resposta 200 sem escrever backend/affiliates.json
    const validAdd = await httpRequest(port, '/api/afiliado/adicionar', {
      method: 'POST',
      headers: authHeaders,
      body: {
        produtoId: 'produto-teste-memoria-001',
        titulo: 'Produto Teste Memória',
        afiliado_url: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20',
      },
    });
    assert.equal(validAdd.status, 200);
    assert.equal(validAdd.json?.sucesso, true);

    const validUpdate = await httpRequest(port, '/api/atualizar-afiliados', {
      method: 'POST',
      headers: authHeaders,
      body: {
        'produto-teste-memoria-002': {
          amazon: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20',
        },
      },
    });
    assert.equal(validUpdate.status, 200);
    assert.equal(validUpdate.json?.sucesso, true);

    const currentFileContent = fs.existsSync(affiliatesPath)
      ? fs.readFileSync(affiliatesPath, 'utf8')
      : null;
    assert.equal(currentFileContent, originalFileContent);
    ok('3. DISABLE_AFFILIATES_FILE_WRITE=true mantém backend/affiliates.json intacto');

    console.log(`ALL PASSED: ${passed}/3 cases`);
  } finally {
    if (prevToken === undefined) {
      delete process.env.ADMIN_API_TOKEN;
    } else {
      process.env.ADMIN_API_TOKEN = prevToken;
    }
    await new Promise(resolve => server.close(resolve));
  }
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
