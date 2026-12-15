const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const axios = require('axios');

const urlGuard = require('./url-guard');
const MercadoLivreAPI = require('./mercadolivre-api');
const {
  resolveClientIp,
  createRateLimiter
} = require('./rate-limit');

function resetAllLimiters(app) {
  for (const limiter of Object.values(app.rateLimiters)) {
    limiter.reset();
  }
  app.adminAuthGuard.reset();
}

async function runTests() {
  let passed = 0;
  function testOk(name) {
    passed += 1;
    console.log(`PASS: ${name}`);
  }

  // 1. resolveClientIp: local direct mode vs Vercel mode + anti-spoofing
  const reqSpoofed = {
    socket: { remoteAddress: '::ffff:198.51.100.5' },
    headers: {
      'x-forwarded-for': '203.0.113.99, 198.51.100.20',
      'x-real-ip': '203.0.113.88',
      'x-vercel-forwarded-for': '203.0.113.77'
    }
  };
  assert.equal(resolveClientIp(reqSpoofed, { isVercel: false }), '198.51.100.5');
  assert.equal(resolveClientIp(reqSpoofed, { isVercel: true }), '203.0.113.77');

  const reqXffOnly = {
    socket: { remoteAddress: '10.0.0.1' },
    headers: {
      'x-forwarded-for': '1.1.1.1, not-an-ip, 203.0.113.45'
    }
  };
  assert.equal(resolveClientIp(reqXffOnly, { isVercel: true }), '203.0.113.45');
  assert.equal(resolveClientIp(reqXffOnly, { isVercel: false }), '10.0.0.1');
  testOk('1. Client IP resolution ignores spoofed headers locally and uses rightmost trusted IP on Vercel');

  // 2. createRateLimiter: window recovery & bounded store capacity
  let fakeTime = 1_000_000;
  const boundedLimiter = createRateLimiter({
    name: 'unit-bounded',
    windowMs: 80,
    max: 2,
    maxEntries: 5,
    isVercel: false
  });

  for (let i = 0; i < 25; i++) {
    let nextCalled = false;
    boundedLimiter(
      { socket: { remoteAddress: `192.0.2.${i + 1}` }, headers: {} },
      { set() {}, status() { return { json() {} }; } },
      () => { nextCalled = true; }
    );
    assert.equal(nextCalled, true);
  }
  assert.ok(boundedLimiter.store.size <= 5, `Store size ${boundedLimiter.store.size} exceeded maxEntries=5`);

  const windowLimiter = createRateLimiter({
    name: 'unit-window',
    windowMs: 80,
    max: 1,
    maxEntries: 10,
    isVercel: false,
    now: () => fakeTime
  });
  let statusSeen = null;
  let headersSeen = {};
  const makeRes = () => ({
    set(k, v) { headersSeen[k] = v; },
    status(code) {
      statusSeen = code;
      return { json(body) { headersSeen._body = body; } };
    }
  });
  let passed1 = false;
  windowLimiter({ socket: { remoteAddress: '198.51.100.1' }, headers: {} }, makeRes(), () => { passed1 = true; });
  assert.equal(passed1, true);

  let passed2 = false;
  windowLimiter({ socket: { remoteAddress: '198.51.100.1' }, headers: {} }, makeRes(), () => { passed2 = true; });
  assert.equal(passed2, false);
  assert.equal(statusSeen, 429);
  assert.ok(Number(headersSeen['Retry-After']) >= 1);
  assert.equal(headersSeen._body.codigo, 'RATE_LIMITED');

  // Real timer recovery test (without fakeTime)
  const realTimerLimiter = createRateLimiter({
    name: 'unit-real-timer',
    windowMs: 70,
    max: 1,
    isVercel: false
  });
  let allowedBefore = false;
  realTimerLimiter({ socket: { remoteAddress: '198.51.100.2' }, headers: {} }, makeRes(), () => { allowedBefore = true; });
  assert.equal(allowedBefore, true);

  let blockedDuringWindow = false;
  statusSeen = null;
  realTimerLimiter({ socket: { remoteAddress: '198.51.100.2' }, headers: {} }, makeRes(), () => { blockedDuringWindow = true; });
  assert.equal(blockedDuringWindow, false);
  assert.equal(statusSeen, 429);

  await new Promise((r) => setTimeout(r, 100));
  let recoveredAfterWindow = false;
  realTimerLimiter({ socket: { remoteAddress: '198.51.100.2' }, headers: {} }, makeRes(), () => { recoveredAfterWindow = true; });
  assert.equal(recoveredAfterWindow, true);
  testOk('2. Rate limiter recovers after window expiration and bounds counter store');

  // 3. MercadoLivreAPI bounded LRU/TTL cache
  const origAxiosGet = axios.get;
  let cacheAxiosHits = 0;
  axios.get = async (_url, config) => {
    cacheAxiosHits += 1;
    return { data: { title: `Item ${config.params.url}`, price: 100, permalink: config.params.url } };
  };
  try {
    const mlBounded = new MercadoLivreAPI('fake-key', 'mercado-libre7.p.rapidapi.com', {
      maxCacheEntries: 3,
      cacheTtlMs: 5000
    });
    await mlBounded.buscarProduto('https://www.mercadolivre.com.br/p/MLB1');
    await mlBounded.buscarProduto('https://www.mercadolivre.com.br/p/MLB2');
    await mlBounded.buscarProduto('https://www.mercadolivre.com.br/p/MLB3');
    assert.equal(mlBounded.cache.size, 3);
    assert.equal(cacheAxiosHits, 3);

    // Access MLB1 so MLB2 becomes LRU
    await mlBounded.buscarProduto('https://www.mercadolivre.com.br/p/MLB1');
    assert.equal(cacheAxiosHits, 3);

    // Insert MLB4 -> MLB2 must be evicted
    await mlBounded.buscarProduto('https://www.mercadolivre.com.br/p/MLB4');
    assert.equal(mlBounded.cache.size, 3);
    assert.equal(cacheAxiosHits, 4);

    // MLB1 still cached; MLB2 triggers new axios call
    await mlBounded.buscarProduto('https://www.mercadolivre.com.br/p/MLB1');
    assert.equal(cacheAxiosHits, 4);
    await mlBounded.buscarProduto('https://www.mercadolivre.com.br/p/MLB2');
    assert.equal(cacheAxiosHits, 5);

    // TTL expiry test
    const mlShortTtl = new MercadoLivreAPI('fake-key', 'mercado-libre7.p.rapidapi.com', {
      maxCacheEntries: 5,
      cacheTtlMs: 40
    });
    await mlShortTtl.buscarProduto('https://www.mercadolivre.com.br/p/MLB90');
    assert.equal(cacheAxiosHits, 6);
    await new Promise((r) => setTimeout(r, 65));
    await mlShortTtl.buscarProduto('https://www.mercadolivre.com.br/p/MLB90');
    assert.equal(cacheAxiosHits, 7);
  } finally {
    axios.get = origAxiosGet;
  }
  testOk('3. MercadoLivreAPI cache enforces max entries (LRU) and TTL expiration');

  // 4. Express server integration tests (isolated, no internet, no disk writes)
  const adminToken = 'etapa2b-test-admin-token-0123456789';
  process.env.VERCEL = '1';
  process.env.DISABLE_AFFILIATES_FILE_WRITE = 'true';
  process.env.ADMIN_API_TOKEN = adminToken;
  process.env.ALLOWED_ORIGIN = 'http://localhost:3001';
  delete process.env.RAPIDAPI_KEY;
  delete process.env.GROQ_API_KEY;

  const tempBlogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'achadocerto-blog-test-'));
  for (let i = 1; i <= 12; i++) {
    fs.writeFileSync(
      path.join(tempBlogDir, `post-${i}.html`),
      `<!DOCTYPE html><html><head><title>Produto Teste ${i} | Achado VIP</title></head><body><a href="https://mercadolivre.com/sec/test${i}">Comprar</a></body></html>`
    );
  }

  const app = require('./server');
  const apiServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${apiServer.address().port}`;

  let axiosCalls = 0;
  let expandCalls = 0;
  const origExpand = urlGuard.safeExpandUrl;

  try {
    // Test 4a: All 7 protected routes allow up to limit and return 429 + Retry-After BEFORE external calls
    axios.get = async (reqUrl, config) => {
      axiosCalls += 1;
      if (reqUrl.includes('listings_for_search')) {
        return { data: { results: [{ id: '1', title: 'Notebook', url: 'https://www.mercadolivre.com.br/p/MLB1', preco: 1000 }] } };
      }
      if (reqUrl.includes('reviews_for_listing')) {
        return { data: { reviews: [{ rating: 5 }] } };
      }
      return {
        data: {
          title: `Prod ${config?.params?.url || ''}`,
          price: 200,
          original_price: 250,
          permalink: config?.params?.url || 'https://www.mercadolivre.com.br/p/MLB1',
          thumbnail: 'https://http2.mlstatic.com/x.jpg',
          rating: 4.7,
          sold_quantity: 20,
          seller_nickname: 'Loja',
          condition: 'novo',
          available_quantity: 5
        }
      };
    };

    urlGuard.safeExpandUrl = async (targetUrl) => {
      expandCalls += 1;
      return {
        finalUrl: `https://www.mercadolivre.com.br/p/MLB_EXPANDED_${expandCalls}`,
        statusCode: 200,
        redirects: 1,
        expanded: true,
        source: targetUrl
      };
    };

    const routeSpecs = [
      {
        name: 'POST /api/comparativo',
        limit: 6,
        req: (i) => fetch(`${baseUrl}/api/comparativo`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: [`https://www.mercadolivre.com.br/p/MLB_CMP_${i}`] })
        }),
        expectExternalCalls: (i) => i <= 6
      },
      {
        name: 'POST /api/produto',
        limit: 20,
        req: (i) => fetch(`${baseUrl}/api/produto`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: `https://www.mercadolivre.com.br/p/MLB_PROD_${i}` })
        }),
        expectExternalCalls: (i) => i <= 20
      },
      {
        name: 'POST /api/avaliacoes',
        limit: 20,
        req: (i) => fetch(`${baseUrl}/api/avaliacoes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: `https://www.mercadolivre.com.br/p/MLB_REV_${i}` })
        }),
        expectExternalCalls: (i) => i <= 20
      },
      {
        name: 'GET /api/buscar/:termo',
        limit: 15,
        req: (i) => fetch(`${baseUrl}/api/buscar/notebook-${i}`),
        expectExternalCalls: (i) => i <= 15
      },
      {
        name: 'GET /api/produtos-ml-aleatorios',
        limit: 15,
        req: () => fetch(`${baseUrl}/api/produtos-ml-aleatorios`),
        expectExternalCalls: (i) => i <= 15
      },
      {
        name: 'POST /api/expandir-link',
        limit: 20,
        req: (i) => fetch(`${baseUrl}/api/expandir-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: `https://mercadolivre.com/sec/short${i}` })
        }),
        expectExternalCalls: (i) => i <= 20
      }
    ];

    for (const spec of routeSpecs) {
      resetAllLimiters(app);
      axiosCalls = 0;
      expandCalls = 0;
      let callsAtLimit = 0;

      for (let i = 1; i <= spec.limit + 2; i++) {
        const res = await spec.req(i);
        if (i <= spec.limit) {
          assert.equal(res.status, 200, `${spec.name} request #${i} expected 200, got ${res.status}`);
          if (i === spec.limit) {
            callsAtLimit = axiosCalls + expandCalls;
            assert.ok(callsAtLimit > 0, `${spec.name} should have invoked external call within limit`);
          }
        } else {
          assert.equal(res.status, 429, `${spec.name} request #${i} expected 429, got ${res.status}`);
          const retryAfter = Number(res.headers.get('retry-after'));
          assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1, `${spec.name} missing Retry-After`);
          const json = await res.json();
          assert.equal(json.sucesso, false);
          assert.equal(json.codigo, 'RATE_LIMITED');
          assert.equal(axiosCalls + expandCalls, callsAtLimit, `${spec.name} must block BEFORE external calls`);
        }
      }
    }

    // 7th protected route: GET /api/post-aleatorio (local env so BLOG_DIR_PATH can point to tempBlogDir)
    resetAllLimiters(app);
    delete process.env.VERCEL;
    process.env.BLOG_DIR_PATH = tempBlogDir;
    try {
      expandCalls = 0;
      let expandAtLimit = 0;
      for (let i = 1; i <= 17; i++) {
        const res = await fetch(`${baseUrl}/api/post-aleatorio`);
        if (i <= 15) {
          assert.equal(res.status, 200, `GET /api/post-aleatorio #${i} expected 200`);
          if (i === 15) expandAtLimit = expandCalls;
        } else {
          assert.equal(res.status, 429, `GET /api/post-aleatorio #${i} expected 429`);
          assert.ok(Number(res.headers.get('retry-after')) >= 1);
          assert.equal(expandCalls, expandAtLimit, 'post-aleatorio must block before safeExpandUrl');
        }
      }
    } finally {
      delete process.env.BLOG_DIR_PATH;
      process.env.VERCEL = '1';
    }
    testOk('4. All 7 costly public routes enforce per-profile limits, Retry-After, and block before external calls');

    // Test 5: Route isolation (exhausting /api/comparativo does not affect /api/produto or /api/expandir-link)
    resetAllLimiters(app);
    for (let i = 1; i <= 7; i++) {
      const r = await fetch(`${baseUrl}/api/comparativo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: ['https://www.mercadolivre.com.br/p/MLB_ISO_1'] })
      });
      if (i === 7) assert.equal(r.status, 429);
    }
    const prodAfterCompLimit = await fetch(`${baseUrl}/api/produto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.mercadolivre.com.br/p/MLB_ISO_2' })
    });
    assert.equal(prodAfterCompLimit.status, 200);
    const expAfterCompLimit = await fetch(`${baseUrl}/api/expandir-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://mercadolivre.com/sec/iso3' })
    });
    assert.equal(expAfterCompLimit.status, 200);
    testOk('5. Different routes maintain independent rate-limit counters');

    // Test 6: Distinct IPs vs forged headers in Vercel mode and Direct/Local mode
    resetAllLimiters(app);
    process.env.VERCEL = '1';
    for (let i = 1; i <= 6; i++) {
      const r = await fetch(`${baseUrl}/api/comparativo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-vercel-forwarded-for': '198.51.100.10'
        },
        body: JSON.stringify({ urls: ['https://www.mercadolivre.com.br/p/MLB_IP1'] })
      });
      assert.equal(r.status, 200);
    }
    // 7th from 198.51.100.10 blocked
    const ip1Blocked = await fetch(`${baseUrl}/api/comparativo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-vercel-forwarded-for': '198.51.100.10',
        'x-forwarded-for': '203.0.113.99' // forged attempt
      },
      body: JSON.stringify({ urls: ['https://www.mercadolivre.com.br/p/MLB_IP1'] })
    });
    assert.equal(ip1Blocked.status, 429);

    // Spoofed left-side XFF still resolves rightmost 198.51.100.10 -> blocked
    const ip1RightmostSpoof = await fetch(`${baseUrl}/api/comparativo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': '203.0.113.250, 198.51.100.10'
      },
      body: JSON.stringify({ urls: ['https://www.mercadolivre.com.br/p/MLB_IP1'] })
    });
    assert.equal(ip1RightmostSpoof.status, 429);

    // Distinct IP 198.51.100.11 still allowed
    const ip2Allowed = await fetch(`${baseUrl}/api/comparativo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-vercel-forwarded-for': '198.51.100.11'
      },
      body: JSON.stringify({ urls: ['https://www.mercadolivre.com.br/p/MLB_IP2'] })
    });
    assert.equal(ip2Allowed.status, 200);

    // Direct/local mode: forged headers are completely ignored -> all share socket IP
    resetAllLimiters(app);
    delete process.env.VERCEL;
    try {
      for (let i = 1; i <= 7; i++) {
        const r = await fetch(`${baseUrl}/api/comparativo`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': `203.0.113.${i}`,
            'x-real-ip': `203.0.114.${i}`,
            'x-vercel-forwarded-for': `203.0.115.${i}`
          },
          body: JSON.stringify({ urls: ['https://www.mercadolivre.com.br/p/MLB_LOC'] })
        });
        if (i <= 6) assert.equal(r.status, 200);
        else assert.equal(r.status, 429, 'Forged headers must not bypass direct socket IP limit');
      }
    } finally {
      process.env.VERCEL = '1';
    }
    testOk('6. Distinct IPs tracked cleanly and forged forwarded headers cannot bypass limits');

    // Test 7: /api/post-aleatorio loop attempt cap (12 posts in dir -> max 5 attempts)
    resetAllLimiters(app);
    delete process.env.VERCEL;
    process.env.BLOG_DIR_PATH = tempBlogDir;
    let postAttemptCount = 0;
    urlGuard.safeExpandUrl = async () => {
      postAttemptCount += 1;
      return {
        finalUrl: 'https://mercadolivre.com/sec/dead',
        statusCode: 404,
        redirects: 0,
        expanded: false
      };
    };
    try {
      const deadPostRes = await fetch(`${baseUrl}/api/post-aleatorio`);
      assert.equal(deadPostRes.status, 502);
      assert.equal(postAttemptCount, 5, `Expected max 5 attempts in /api/post-aleatorio, got ${postAttemptCount}`);
    } finally {
      delete process.env.BLOG_DIR_PATH;
      process.env.VERCEL = '1';
      urlGuard.safeExpandUrl = origExpand;
    }
    testOk('7. /api/post-aleatorio enforces MAX_POST_ALEATORIO_ATTEMPTS=5 across 12 HTML posts');

    // Test 8: Per-route payload limits (reject oversized public payloads while preserving 10mb on /api/salvar-post)
    resetAllLimiters(app);
    const oversizedSmall = JSON.stringify({ url: `https://www.mercadolivre.com.br/p/${'a'.repeat(20 * 1024)}` });
    const prodTooBig = await fetch(`${baseUrl}/api/produto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedSmall
    });
    assert.equal(prodTooBig.status, 413);

    const oversizedMedium = JSON.stringify({ urls: Array.from({ length: 10 }, () => `https://www.mercadolivre.com.br/p/${'b'.repeat(4000)}`) });
    const compTooBig = await fetch(`${baseUrl}/api/comparativo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedMedium
    });
    assert.equal(compTooBig.status, 413);

    // /api/salvar-post must accept ~120KB HTML payload from authenticated admin (returns 403 because ENABLE_LOCAL_POST_SAVE is disabled, NOT 413)
    const largeHtmlPayload = JSON.stringify({
      produto: { titulo: 'Produto Grande Teste' },
      html: `<html><body>${'x'.repeat(120 * 1024)}</body></html>`
    });
    const savePostLarge = await fetch(`${baseUrl}/api/salvar-post`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Token': adminToken
      },
      body: largeHtmlPayload
    });
    assert.equal(savePostLarge.status, 403);

    // Unauthenticated large payload to /api/salvar-post must be blocked with 401 BEFORE body parsing
    const unauthLarge = await fetch(`${baseUrl}/api/salvar-post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: largeHtmlPayload
    });
    assert.equal(unauthLarge.status, 401);
    testOk('8. Route payload limits reject oversized public JSON (413) and preserve /api/salvar-post');

    // Test 9: Preserved routes (/api/health, /api/afiliado/:id) & valid admin vs invalid auth flood
    resetAllLimiters(app);
    for (let i = 0; i < 30; i++) {
      const h = await fetch(`${baseUrl}/api/health`);
      assert.equal(h.status, 200);
      const aff = await fetch(`${baseUrl}/api/afiliado/motorola-moto-e14?pagina=blog/test.html`);
      assert.equal(aff.status, 200);
    }

    // Valid admin works continuously without hitting public limits
    for (let i = 0; i < 15; i++) {
      const statsRes = await fetch(`${baseUrl}/api/afiliados/stats`, {
        headers: { 'X-Admin-Token': adminToken }
      });
      assert.equal(statsRes.status, 200);
    }

    // Invalid auth flood from 198.51.100.77 blocked on 11th attempt, valid admin on 198.51.100.88 unaffected
    for (let i = 1; i <= 10; i++) {
      const badAuth = await fetch(`${baseUrl}/api/afiliados/stats`, {
        headers: {
          'x-vercel-forwarded-for': '198.51.100.77',
          'X-Admin-Token': 'wrong-token'
        }
      });
      assert.equal(badAuth.status, 401);
    }
    const bruteBlocked = await fetch(`${baseUrl}/api/afiliados/stats`, {
      headers: {
        'x-vercel-forwarded-for': '198.51.100.77',
        'X-Admin-Token': 'wrong-token'
      }
    });
    assert.equal(bruteBlocked.status, 429);
    assert.ok(Number(bruteBlocked.headers.get('retry-after')) >= 1);
    assert.equal((await bruteBlocked.json()).codigo, 'AUTH_RATE_LIMITED');

    const validAdminOtherIp = await fetch(`${baseUrl}/api/afiliados/stats`, {
      headers: {
        'x-vercel-forwarded-for': '198.51.100.88',
        'X-Admin-Token': adminToken
      }
    });
    assert.equal(validAdminOtherIp.status, 200);
    testOk('9. Health, public affiliate links, and valid admin routes preserved; invalid auth flood blocked');

    console.log(`\nALL PASSED: ${passed}/9 groups`);
  } finally {
    axios.get = origAxiosGet;
    urlGuard.safeExpandUrl = origExpand;
    await new Promise((resolve) => apiServer.close(resolve));
    fs.rmSync(tempBlogDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
