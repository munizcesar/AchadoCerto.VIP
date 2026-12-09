const assert = require('node:assert/strict');
const axios = require('axios');
const MercadoLivreAPI = require('./mercadolivre-api');
const urlGuard = require('./url-guard');
const { UrlSecurityError } = urlGuard;

async function runTests() {
  let passed = 0;
  function ok(name) {
    passed += 1;
    console.log(`PASS: ${name}`);
  }

  // 1. Cache LRU + TTL: expiração por TTL e evicção da mais antiga ao atingir o teto
  {
    const realDateNow = Date.now;
    let fakeNow = 1_000_000;
    Date.now = () => fakeNow;
    try {
      const api = new MercadoLivreAPI('key', 'host', { cacheTtlMs: 1000, maxCacheEntries: 2 });

      api.setCacheEntry('k1', { id: 1 });
      fakeNow += 100;
      api.setCacheEntry('k2', { id: 2 });

      // Acessa k1 para torná-la mais recente que k2
      assert.deepEqual(api.getCacheEntry('k1'), { id: 1 });

      // Inserir k3 com teto 2 deve evictar k2 (mais antiga sem uso recente)
      fakeNow += 100;
      api.setCacheEntry('k3', { id: 3 });
      assert.equal(api.getCacheEntry('k2'), undefined, 'k2 deve ser evictada por LRU');
      assert.deepEqual(api.getCacheEntry('k1'), { id: 1 });
      assert.deepEqual(api.getCacheEntry('k3'), { id: 3 });

      // Avança além do TTL -> k1 e k3 expiram
      fakeNow += 1500;
      assert.equal(api.getCacheEntry('k1'), undefined, 'k1 deve expirar após TTL');
      assert.equal(api.getCacheEntry('k3'), undefined, 'k3 deve expirar após TTL');
      ok('1. Cache LRU+TTL (expiracao apos TTL e eviccao LRU no teto)');
    } finally {
      Date.now = realDateNow;
    }
  }

  // 2. resolverUrlCurta: preserva URL encurtada válida (mock safeExpandUrl) e rejeita URL inválida/SSRF
  {
    const api = new MercadoLivreAPI('key', 'host');
    const origSafeExpand = urlGuard.safeExpandUrl;
    try {
      let seenUrl = null;
      urlGuard.safeExpandUrl = async (targetUrl) => {
        seenUrl = targetUrl;
        return {
          finalUrl: 'https://www.mercadolivre.com.br/p/MLB123456',
          statusCode: 200,
          redirects: 1,
          expanded: true
        };
      };

      const resolved = await api.resolverUrlCurta('https://mercadolivre.com/sec/abc123');
      assert.equal(seenUrl, 'https://mercadolivre.com/sec/abc123');
      assert.equal(resolved, 'https://www.mercadolivre.com.br/p/MLB123456');

      await assert.rejects(
        () => api.resolverUrlCurta('http://127.0.0.1/sec/abc'),
        err => err instanceof UrlSecurityError
      );
      await assert.rejects(
        () => api.resolverUrlCurta('https://evil.example.com/sec/abc'),
        err => err instanceof UrlSecurityError
      );
      ok('2. resolverUrlCurta preserva URL encurtada valida e rejeita URL invalida/SSRF');
    } finally {
      urlGuard.safeExpandUrl = origSafeExpand;
    }
  }

  // 3. maxRedirects: 0 nas chamadas axios (via mock sem rede)
  {
    const api = new MercadoLivreAPI('key', 'host');
    const origAxiosGet = axios.get;
    const capturedConfigs = [];
    try {
      axios.get = async (_url, config) => {
        capturedConfigs.push(config);
        return { data: { ok: true } };
      };

      await api.buscarProduto('https://www.mercadolivre.com.br/p/MLB999');
      await api.buscarAvaliacoes('https://www.mercadolivre.com.br/p/MLB999');
      await api.buscarPorTermo('fone');
      await api.buscarPorCategoria('MLB1000');

      assert.equal(capturedConfigs.length, 4);
      for (const cfg of capturedConfigs) {
        assert.equal(cfg.maxRedirects, 0, 'Toda chamada axios.get deve usar maxRedirects: 0');
        assert.equal(cfg.maxContentLength, 2 * 1024 * 1024, 'Toda chamada axios.get deve limitar maxContentLength');
      }
      ok('3. maxRedirects: 0 e maxContentLength verificados nas 4 chamadas axios');
    } finally {
      axios.get = origAxiosGet;
    }
  }

  console.log(`\nALL PASSED: ${passed}/3 cases`);
}

runTests().catch(err => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
