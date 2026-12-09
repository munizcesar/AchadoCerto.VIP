const assert = require('node:assert/strict');
const http = require('node:http');

process.env.DISABLE_AFFILIATES_FILE_WRITE = 'true';

const app = require('./server');
const {
  escapeHtml,
  safeJsonLd,
  sanitizeHttpUrl,
  isValidProductId,
  sanitizePageKey,
  requireAdminAuth
} = require('./security');
const {
  resolveClientIp,
  createRateLimiter,
  createAuthFailureGuard
} = require('./rate-limit');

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

  // 1. XSS em HTML e JSON-LD + Diretriz editorial
  {
    const xssTitle = 'Produto "Top" </script><script>alert(1)</script> & <img src=x onerror=alert(1)>';
    const xssContent = 'Linha 1 <script>alert(2)</script>\nLinha 2 "aspas" & \'simples\'';
    const html = app.gerarHTMLPost(
      xssTitle,
      xssContent,
      {
        titulo: xssTitle,
        categoria: 'tech"><script>alert(3)</script>',
        vendedor: 'Loja"</script><svg onload=alert(1)>',
        imagem: 'javascript:alert(1)',
        preco: 199.9
      },
      'javascript:alert(document.cookie)'
    );

    assert.equal(html.includes('<script>alert('), false, 'Nao deve haver <script> injetado');
    assert.equal(html.includes('onerror=alert(1)>'), false, 'Nao deve haver atributo HTML nao escapado');
    assert.equal(html.includes('javascript:alert'), false, 'URLs javascript: devem ser bloqueadas');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'Titulo deve estar escapado em HTML');
    assert.ok(html.includes('\\u003c/script\\u003e'), 'JSON-LD deve escapar </script>');
    assert.ok(html.includes('rel="noopener noreferrer"'), 'Link externo deve conter rel="noopener noreferrer"');

    // Diretriz editorial: sem promessas de preco nas meta tags e box
    assert.equal(/melhor pre[cç]o/i.test(html), false, 'Nao deve conter "melhor preco"');
    assert.equal(/pre[cç]o e onde comprar/i.test(html), false, 'Nao deve conter "preco e onde comprar"');
    assert.equal(/R\$\s*199\.90/i.test(html), false, 'Nao deve exibir preco R$ no HTML');
    assert.equal(/"price":/i.test(html), false, 'Schema Product nao deve expor price');
    ok('1. XSS em HTML/JSON-LD bloqueado e diretriz editorial sem precos preservada');
  }

  // 2. Sanitizadores e validadores de entrada
  {
    assert.equal(escapeHtml('a&b<c>d"e\'f'), 'a&amp;b&lt;c&gt;d&quot;e&#39;f');
    assert.equal(sanitizeHttpUrl('https://mercadolivre.com.br/item', 'https://achadocerto.vip'), 'https://mercadolivre.com.br/item');
    assert.equal(sanitizeHttpUrl('javascript:alert(1)', 'https://achadocerto.vip'), 'https://achadocerto.vip');
    assert.equal(sanitizeHttpUrl('data:text/html,<script>', 'https://achadocerto.vip'), 'https://achadocerto.vip');
    assert.equal(isValidProductId('produto-123_ok'), true);
    assert.equal(isValidProductId('__proto__'), false);
    assert.equal(isValidProductId('constructor'), false);
    assert.equal(isValidProductId('../etc'), false);
    assert.equal(sanitizePageKey('meu-post.html'), 'meu-post.html');
    assert.equal(sanitizePageKey('__proto__'), null);
    const jsonLd = safeJsonLd({ name: '</script><script>x</script>\u2028\u2029' });
    assert.equal(jsonLd.includes('</script>'), false);
    ok('2. Sanitizadores, allowlist HTTP(S), JSON-LD e bloqueio de prototype keys');
  }

  // 3. Compatibilidade Groq SDK (chat.completions.create), fallback e timeout (com mocks)
  {
    const sampleProduct = { titulo: 'Fone Bluetooth Teste', avaliacao: 4.8, vendidos: 500, condicao: 'novo', categoria: 'tech' };

    // Sucesso com mock
    let capturedParams = null;
    const mockGroqOk = {
      chat: {
        completions: {
          create: async params => {
            capturedParams = params;
            return { choices: [{ message: { content: 'Conteudo mockado com sucesso.' } }] };
          }
        }
      }
    };
    const resOk = await app.gerarConteudoPost(sampleProduct, { groqClient: mockGroqOk, apiKey: 'mock-key' });
    assert.equal(resOk, 'Conteudo mockado com sucesso.');
    assert.equal(Array.isArray(capturedParams.messages), true);

    // Erro na chamada -> fallback
    const mockGroqErr = {
      chat: {
        completions: {
          create: async () => { throw new Error('API indisponivel'); }
        }
      }
    };
    const resErr = await app.gerarConteudoPost(sampleProduct, { groqClient: mockGroqErr, apiKey: 'mock-key' });
    assert.ok(resErr.includes('Por que este produto?'), 'Erro deve acionar fallback');

    // Timeout -> cancela AbortSignal efetivamente e aciona fallback
    let observedAborted = false;
    const mockGroqSlow = {
      chat: {
        completions: {
          create: (_body, opts) => new Promise((_resolve, reject) => {
            assert.ok(opts && opts.signal instanceof AbortSignal, 'AbortSignal deve ser passado ao SDK Groq');
            opts.signal.addEventListener('abort', () => {
              observedAborted = true;
              reject(new Error('Request aborted by AbortController'));
            });
          })
        }
      }
    };
    const resTimeout = await app.gerarConteudoPost(sampleProduct, { groqClient: mockGroqSlow, apiKey: 'mock-key', timeoutMs: 25 });
    assert.equal(observedAborted, true, 'Timeout deve acionar abort() no AbortController');
    assert.ok(resTimeout.includes('Por que este produto?'), 'Timeout deve acionar fallback');

    // Sem API key -> fallback
    const resNoKey = await app.gerarConteudoPost(sampleProduct, { apiKey: '' });
    assert.ok(resNoKey.includes('Por que este produto?'), 'Ausencia de API key deve acionar fallback');
    ok('3. Groq chat.completions.create com mocks, erro, timeout e fallback');
  }

  // 4. Autenticacao administrativa e protecao contra brute force 401
  {
    const prevToken = process.env.ADMIN_API_TOKEN;
    try {
      const makeRes = () => {
        const headers = {};
        const r = {
          statusCode: 200,
          body: null,
          set(k, v) { headers[k.toLowerCase()] = v; },
          status(c) { this.statusCode = c; return this; },
          json(b) { this.body = b; return this; },
          end() {}
        };
        r.headers = headers;
        return r;
      };

      // Sem token configurado -> 503
      delete process.env.ADMIN_API_TOKEN;
      const r503 = makeRes();
      requireAdminAuth({ headers: {} }, r503, () => { throw new Error('Nao deveria passar'); });
      assert.equal(r503.statusCode, 503);

      // Token configurado: 401 invalido, 200 valido, 429 apos rajada 401
      process.env.ADMIN_API_TOKEN = 'token_super_secreto_teste_32_chars';
      const guard = createAuthFailureGuard(requireAdminAuth, { max: 2, windowMs: 60000 });
      const reqBad = { headers: { authorization: 'Bearer errado' }, socket: { remoteAddress: '127.0.0.1' } };
      for (let i = 0; i < 2; i++) {
        const r401 = makeRes();
        guard(reqBad, r401, () => {});
        r401.end();
        assert.equal(r401.statusCode, 401);
      }
      const r429 = makeRes();
      guard(reqBad, r429, () => {});
      assert.equal(r429.statusCode, 429);

      // Token valido com IP distinto passa
      const reqOk = { headers: { 'x-admin-token': 'token_super_secreto_teste_32_chars' }, socket: { remoteAddress: '10.0.0.2' } };
      let nextCalled = false;
      guard(reqOk, makeRes(), () => { nextCalled = true; });
      assert.equal(nextCalled, true);
      ok('4. Autenticacao administrativa (503, 401, 429, token valido)');
    } finally {
      if (prevToken === undefined) delete process.env.ADMIN_API_TOKEN;
      else process.env.ADMIN_API_TOKEN = prevToken;
    }
  }

  // 5. Rate Limit unitario e resolveClientIp
  {
    assert.equal(resolveClientIp({ headers: { 'x-forwarded-for': '8.8.8.8' }, socket: { remoteAddress: '127.0.0.1' } }, { isVercel: false }), '127.0.0.1');
    assert.equal(resolveClientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }, socket: { remoteAddress: '127.0.0.1' } }, { isVercel: true }), '5.6.7.8');

    let nowMs = 1000;
    const limiter = createRateLimiter({ max: 2, windowMs: 5000, maxEntries: 2, now: () => nowMs });
    const runHit = ip => {
      const res = { statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      let passedNext = false;
      limiter({ headers: {}, socket: { remoteAddress: ip } }, res, () => { passedNext = true; });
      return { res, passedNext };
    };
    assert.equal(runHit('1.1.1.1').passedNext, true);
    assert.equal(runHit('1.1.1.1').passedNext, true);
    const blocked = runHit('1.1.1.1');
    assert.equal(blocked.passedNext, false);
    assert.equal(blocked.res.statusCode, 429);
    assert.ok(blocked.res.headers['Retry-After']);

    nowMs += 6000;
    assert.equal(runHit('1.1.1.1').passedNext, true, 'Janela expirada deve liberar');
    ok('5. Rate limiter unitario (janela, reset e resolveClientIp)');
  }

  // 6. Testes HTTP integrados no app Express: rotas admin reais, afiliado valido/invalido, compatibilidade e rate limit
  {
    app.affiliatesRateLimiter.reset();
    app.adminAuthGuard.reset();
    const affiliatesJson = require('./affiliates.json');
    const firstActiveId = Object.keys(affiliatesJson.produtos || {}).find(k => affiliatesJson.produtos[k]?.ativo);
    assert.ok(firstActiveId, 'Deve existir ao menos um produto ativo em affiliates.json para o teste');

    const prevToken = process.env.ADMIN_API_TOKEN;
    const server = await new Promise(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address();

    try {
      const health = await httpRequest(port, '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json?.status, 'OK');

      const cacheClearGet = await httpRequest(port, '/api/cache/limpar');
      assert.equal(cacheClearGet.status, 405);
      assert.equal(cacheClearGet.headers['allow'], 'POST');

      // Rotas administrativas reais sem ADMIN_API_TOKEN configurado -> 503
      delete process.env.ADMIN_API_TOKEN;
      for (const adminRoute of [
        { method: 'GET', path: '/api/afiliados/stats' },
        { method: 'POST', path: '/api/cache/limpar' },
        { method: 'POST', path: '/api/gerar-post' },
        { method: 'POST', path: '/api/afiliado/adicionar' },
        { method: 'POST', path: '/api/atualizar-afiliados' },
        { method: 'POST', path: '/api/gerar-post-ia' },
        { method: 'POST', path: '/api/salvar-post' }
      ]) {
        const r503 = await httpRequest(port, adminRoute.path, { method: adminRoute.method });
        assert.equal(r503.status, 503, `${adminRoute.method} ${adminRoute.path} deve retornar 503 sem token no servidor`);
      }

      // Rotas administrativas reais com ADMIN_API_TOKEN configurado
      process.env.ADMIN_API_TOKEN = 'token_admin_teste_seguro_32_chars';
      const rNoToken = await httpRequest(port, '/api/afiliados/stats');
      assert.equal(rNoToken.status, 401, 'Rota admin sem token deve retornar 401');

      const rBadToken = await httpRequest(port, '/api/afiliados/stats', {
        headers: { 'X-Admin-Token': 'token-errado' }
      });
      assert.equal(rBadToken.status, 401, 'Rota admin com token invalido deve retornar 401');

      const rValidToken = await httpRequest(port, '/api/afiliados/stats', {
        headers: { 'X-Admin-Token': 'token_admin_teste_seguro_32_chars' }
      });
      assert.equal(rValidToken.status, 200, 'Rota admin com token valido deve retornar 200');
      assert.equal(rValidToken.json?.sucesso, true);
      assert.ok(rValidToken.json?.stats, 'Stats deve estar presente na resposta');

      const rValidBearer = await httpRequest(port, '/api/afiliados/stats', {
        headers: { Authorization: 'Bearer token_admin_teste_seguro_32_chars' }
      });
      assert.equal(rValidBearer.status, 200, 'Rota admin com Bearer valido deve retornar 200');

      // Endpoint de afiliado com ID valido existente
      const validAff = await httpRequest(port, `/api/afiliado/${firstActiveId}?pagina=teste-post.html`);
      assert.equal(validAff.status, 200);
      assert.equal(validAff.json?.sucesso, true);
      assert.equal(validAff.json?.url, affiliatesJson.produtos[firstActiveId].afiliado_url);
      assert.equal(validAff.json?.pagina, 'teste-post.html');

      const badId = await httpRequest(port, '/api/afiliado/__proto__');
      assert.equal(badId.status, 400);

      const notFound = await httpRequest(port, '/api/afiliado/produto-inexistente-teste');
      assert.equal(notFound.status, 404);
      assert.ok(notFound.headers['x-ratelimit-limit']);

      // Estoura limite de 60 req/min (ja consumimos 3 acima; mais 57 devem passar, a 61a deve retornar 429)
      for (let i = 0; i < 57; i++) {
        const r = await httpRequest(port, '/api/afiliado/produto-inexistente-teste');
        assert.equal(r.status, 404);
      }
      const rateLimited = await httpRequest(port, '/api/afiliado/produto-inexistente-teste');
      assert.equal(rateLimited.status, 429);
      assert.equal(rateLimited.json?.codigo, 'RATE_LIMITED');
      assert.ok(rateLimited.headers['retry-after']);

      app.affiliatesRateLimiter.reset();
      app.adminAuthGuard.reset();
      ok('6. Rotas HTTP reais (admin auth 503/401/200, afiliado valido 200, 400/404/429, cache/limpar)');
    } finally {
      if (prevToken === undefined) delete process.env.ADMIN_API_TOKEN;
      else process.env.ADMIN_API_TOKEN = prevToken;
      await new Promise(resolve => server.close(resolve));
    }
  }

  console.log(`\nALL PASSED: ${passed}/6 groups`);
}

runTests().catch(err => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
