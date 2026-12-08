import assert from 'node:assert/strict';
import { onRequestGet, onRequest, escapeXml, validateSafeImageUrl, CSP_HEADER } from '../functions/og-image/[slug].js';
import { onRequest as ogMiddleware } from '../functions/og-image/_middleware.js';

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'defs',
  'linearGradient',
  'stop',
  'clipPath',
  'rect',
  'circle',
  'text',
  'image',
]);

/**
 * Validador estrutural estrito de XML/SVG:
 * - Verifica balanceamento completo de tags e ausência de '<' ou '&' não escapados em texto/atributos.
 * - Garante que TODAS as tags pertencem à allowlist estática do card OG.
 * - Bloqueia atributos de evento (^on*), xlink:href, style e atributos duplicados.
 * - Quando <image> existe, valida estritamente o atributo href.
 */
function assertValidOgSvg(svgText, { expectImage = null } = {}) {
  assert.equal(typeof svgText, 'string');
  const trimmed = svgText.trim();
  assert.ok(trimmed.startsWith('<svg '), 'SVG deve iniciar com <svg');
  assert.ok(trimmed.endsWith('</svg>'), 'SVG deve terminar com </svg>');

  // Remove comentários XML válidos após checar fechamento
  let withoutComments = '';
  let idx = 0;
  while (idx < trimmed.length) {
    if (trimmed.startsWith('<!--', idx)) {
      const endComment = trimmed.indexOf('-->', idx + 4);
      assert.notEqual(endComment, -1, 'Comentário XML não fechado');
      const innerComment = trimmed.slice(idx + 4, endComment);
      assert.equal(innerComment.includes('--'), false, 'Comentário XML inválido contendo --');
      idx = endComment + 3;
    } else {
      withoutComments += trimmed[idx];
      idx += 1;
    }
  }

  const stack = [];
  const tagsSeen = [];
  const imageHrefs = [];
  let rootCount = 0;
  let pos = 0;

  while (pos < withoutComments.length) {
    const nextLt = withoutComments.indexOf('<', pos);
    const textChunk = nextLt === -1
      ? withoutComments.slice(pos)
      : withoutComments.slice(pos, nextLt);

    assert.equal(textChunk.includes('>'), false, `Caractere '>' solto em texto XML: ${textChunk}`);
    assert.equal(
      /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/.test(textChunk),
      false,
      `Entidade '&' não escapada em texto XML: ${textChunk}`
    );

    if (nextLt === -1) break;

    const nextGt = withoutComments.indexOf('>', nextLt + 1);
    assert.notEqual(nextGt, -1, 'Tag XML não fechada');

    const rawTag = withoutComments.slice(nextLt + 1, nextGt).trim();
    assert.ok(rawTag.length > 0, 'Tag XML vazia');
    assert.equal(rawTag.includes('<'), false, `Caractere '<' dentro de tag XML: ${rawTag}`);

    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim();
      assert.ok(ALLOWED_SVG_TAGS.has(closeName), `Tag de fechamento não permitida: ${closeName}`);
      const expected = stack.pop();
      assert.equal(closeName, expected, `Desbalanceamento XML: esperado </${expected}>, recebido </${closeName}>`);
    } else {
      const selfClosing = rawTag.endsWith('/');
      const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
      const spaceIdx = body.search(/\s/);
      const tagName = spaceIdx === -1 ? body : body.slice(0, spaceIdx);
      const attrStr = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1).trim();

      assert.ok(ALLOWED_SVG_TAGS.has(tagName), `Tag XML não permitida na allowlist: <${tagName}>`);
      tagsSeen.push(tagName);
      if (stack.length === 0) {
        assert.equal(tagName, 'svg', 'Elemento raiz deve ser <svg>');
        rootCount += 1;
      }

      // Parser estrito de atributos
      const seenAttrs = new Set();
      let aPos = 0;
      while (aPos < attrStr.length) {
        while (aPos < attrStr.length && /\s/.test(attrStr[aPos])) aPos += 1;
        if (aPos >= attrStr.length) break;

        const eqIdx = attrStr.indexOf('=', aPos);
        assert.notEqual(eqIdx, -1, `Atributo XML malformado em <${tagName}>: ${attrStr.slice(aPos)}`);
        const attrName = attrStr.slice(aPos, eqIdx).trim();
        assert.ok(/^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/.test(attrName), `Nome de atributo inválido: ${attrName}`);
        assert.equal(seenAttrs.has(attrName), false, `Atributo duplicado '${attrName}' em <${tagName}>`);
        seenAttrs.add(attrName);

        assert.equal(/^on/i.test(attrName), false, `Atributo de evento proibido encontrado: ${attrName}`);
        assert.notEqual(attrName.toLowerCase(), 'xlink:href', 'xlink:href não permitido');
        assert.notEqual(attrName.toLowerCase(), 'style', 'style inline não permitido');

        let qPos = eqIdx + 1;
        while (qPos < attrStr.length && /\s/.test(attrStr[qPos])) qPos += 1;
        const quote = attrStr[qPos];
        assert.ok(quote === '"' || quote === "'", `Atributo '${attrName}' deve usar aspas`);

        const endQuote = attrStr.indexOf(quote, qPos + 1);
        assert.notEqual(endQuote, -1, `Valor de atributo '${attrName}' não fechado`);
        const attrVal = attrStr.slice(qPos + 1, endQuote);

        assert.equal(attrVal.includes('<'), false, `Caractere '<' não escapado em ${attrName}`);
        assert.equal(attrVal.includes('>'), false, `Caractere '>' não escapado em ${attrName}`);
        assert.equal(
          /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/.test(attrVal),
          false,
          `Entidade '&' não escapada em ${attrName}: ${attrVal}`
        );

        if (tagName === 'image' && attrName === 'href') {
          imageHrefs.push(attrVal);
          assert.ok(
            /^(?:\/images\/|https:\/\/achadocerto\.vip\/images\/)[^\s<>"'`\\]+\.(?:webp|png|jpe?g|avif|gif)$/i.test(attrVal),
            `href de <image> fora da política segura: ${attrVal}`
          );
          assert.equal(attrVal.includes('..'), false, 'Path traversal detectado em <image href>');
        }

        aPos = endQuote + 1;
      }

      if (!selfClosing) {
        stack.push(tagName);
      }
    }

    pos = nextGt + 1;
  }

  assert.equal(rootCount, 1, 'Deve existir exatamente um elemento raiz <svg>');
  assert.equal(stack.length, 0, `Tags não fechadas: ${stack.join(', ')}`);

  if (expectImage === true) {
    assert.equal(imageHrefs.length, 1, 'Era esperado exatamente 1 elemento <image>');
  } else if (expectImage === false) {
    assert.equal(imageHrefs.length, 0, 'Não era esperado nenhum elemento <image>');
  }

  return { tagsSeen, imageHrefs };
}

function assertSecurityHeaders(res, { expectedCacheControl } = {}) {
  const csp = res.headers.get('content-security-policy');
  assert.ok(csp, 'Header Content-Security-Policy ausente');
  assert.ok(csp.includes("default-src 'none'"), 'CSP deve incluir default-src none');
  assert.ok(csp.includes('sandbox'), 'CSP deve incluir diretiva sandbox');
  assert.ok(csp.includes("frame-ancestors 'none'"), 'CSP deve incluir frame-ancestors none');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  if (expectedCacheControl) {
    assert.equal(res.headers.get('cache-control'), expectedCacheControl);
  }
}

async function runTests() {
  let passed = 0;
  const testOk = (name) => {
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  // Bloqueia qualquer tentativa de fetch externo durante toda a suíte
  const originalFetch = globalThis.fetch;
  let externalFetchCalls = 0;
  globalThis.fetch = async () => {
    externalFetchCalls += 1;
    throw new Error('External fetch is forbidden in local OG image tests');
  };

  try {
    // 1. Teste unitário de escapeXml e validateSafeImageUrl
    assert.equal(escapeXml('A&B <tag> "x" \'y\'\u0000'), 'A&amp;B &lt;tag&gt; &quot;x&quot; &apos;y&apos;');
    assert.equal(validateSafeImageUrl('/images/posts/item-1.webp').url, '/images/posts/item-1.webp');
    assert.equal(validateSafeImageUrl('https://achadocerto.vip/images/posts/item-1.jpg').url, 'https://achadocerto.vip/images/posts/item-1.jpg');
    assert.equal(validateSafeImageUrl('https://evil.example/x.png').valid, false);
    assert.equal(validateSafeImageUrl('http://achadocerto.vip/images/x.png').valid, false);
    assert.equal(validateSafeImageUrl('javascript:alert(1)').valid, false);
    assert.equal(validateSafeImageUrl('data:image/svg+xml,<svg/>').valid, false);
    assert.equal(validateSafeImageUrl('//evil.example/images/x.png').valid, false);
    assert.equal(validateSafeImageUrl('/images/../admin/secret.png').valid, false);
    assert.equal(validateSafeImageUrl('/images/%2e%2e/secret.png').valid, false);
    assert.equal(validateSafeImageUrl('/images/posts/card.svg').valid, false);
    testOk('1. escapeXml and validateSafeImageUrl enforce strict allowlist and XML escaping');

    // 2. Resposta legítima completa (com imagem interna e com URL https://achadocerto.vip/images/...)
    for (const imgParam of ['/images/posts/creatina-soldiers-500g.webp', 'https://achadocerto.vip/images/posts/whey.jpg']) {
      const reqUrl = new URL('https://achadocerto.vip/og-image/creatina-soldiers-500g');
      reqUrl.searchParams.set('title', "Creatina & Guia 'Pro'");
      reqUrl.searchParams.set('cat', 'Saúde');
      reqUrl.searchParams.set('img', imgParam);

      const res = await onRequestGet({
        params: { slug: 'creatina-soldiers-500g' },
        request: new Request(reqUrl.toString()),
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
      assertSecurityHeaders(res, {
        expectedCacheControl: 'public, max-age=86400, stale-while-revalidate=604800',
      });
      const svg = await res.text();
      const parsed = assertValidOgSvg(svg, { expectImage: true });
      assert.equal(parsed.imageHrefs[0], imgParam);
      assert.ok(svg.includes('Creatina &amp; Guia &apos;Pro&apos;'));
      assert.ok(svg.includes('SAÚDE'));
    }

    // Título longo (>38 chars) com caracteres especiais quebrado em 2 linhas mantém XML válido
    const longTitleUrl = new URL('https://achadocerto.vip/og-image/creatina-longa');
    longTitleUrl.searchParams.set('title', "Creatina Soldiers 500g & Guia 'Completo' de Uso");
    longTitleUrl.searchParams.set('cat', 'Saúde');
    const resLongTitle = await onRequestGet({
      params: { slug: 'creatina-longa' },
      request: new Request(longTitleUrl.toString()),
    });
    assert.equal(resLongTitle.status, 200);
    assertValidOgSvg(await resLongTitle.text(), { expectImage: false });

    // Caso legítimo sem imagem (placeholder)
    const resPlaceholder = await onRequestGet({
      params: { slug: 'post-sem-imagem' },
      request: new Request('https://achadocerto.vip/og-image/post-sem-imagem?title=Teste&cat=Casa'),
    });
    assert.equal(resPlaceholder.status, 200);
    assertSecurityHeaders(resPlaceholder, {
      expectedCacheControl: 'public, max-age=86400, stale-while-revalidate=604800',
    });
    assertValidOgSvg(await resPlaceholder.text(), { expectImage: false });
    testOk('2. Legitimate OG cards (with safe image and placeholder) preserve functionality and headers');

    // 3. Caracteres especiais XML e tentativas de XSS/injeção de atributos em img, cat e title
    const injectionPayloads = [
      '"><script>alert(1)</script><image href="x',
      '" onload="alert(1)" x="',
      '\' onerror="alert(1)" href="x',
      '/images/posts/a.webp" onload="alert(1)',
      'https://evil.com/x.png',
      'javascript:alert(document.domain)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//attacker.example/x.png',
      '/images/../../admin/index.html',
      '/images/posts/evil.svg',
    ];

    for (const payload of injectionPayloads) {
      const reqUrl = new URL('https://achadocerto.vip/og-image/test-xss');
      reqUrl.searchParams.set('title', `Produto <script>alert(1)</script> "teste" & 'ok'`);
      reqUrl.searchParams.set('cat', `Beleza</text><script>alert(1)</script>`);
      reqUrl.searchParams.set('img', payload);

      const res = await onRequestGet({
        params: { slug: 'test-xss' },
        request: new Request(reqUrl.toString()),
      });
      assert.equal(res.status, 200);
      assertSecurityHeaders(res, { expectedCacheControl: 'no-store, max-age=0' });
      const svg = await res.text();
      assertValidOgSvg(svg, { expectImage: false });
      assert.ok(svg.includes('&lt;script&gt;'));
    }

    // Injeção isolada apenas em ?cat= e ?title= (sem ?img=) também mantém XML válido e no-store
    const catOnlyUrl = new URL('https://achadocerto.vip/og-image/test-cat');
    catOnlyUrl.searchParams.set('title', 'Título "normal" & <seguro>');
    catOnlyUrl.searchParams.set('cat', 'tech" fill="red" onmouseover="alert(1)');
    const resCat = await onRequestGet({
      params: { slug: 'test-cat' },
      request: new Request(catOnlyUrl.toString()),
    });
    assert.equal(resCat.status, 200);
    assertValidOgSvg(await resCat.text(), { expectImage: false });
    testOk('3. XML/XSS payloads, event attributes, and dangerous image schemes blocked and parsed safely');

    // 4. Chaves de protótipo em cat & slugs inválidos
    for (const protoCat of ['constructor', '__proto__', 'toString', 'valueOf']) {
      const u = new URL('https://achadocerto.vip/og-image/proto-test');
      u.searchParams.set('cat', protoCat);
      const res = await onRequestGet({
        params: { slug: 'proto-test' },
        request: new Request(u.toString()),
      });
      assert.equal(res.status, 200);
      const svg = await res.text();
      assertValidOgSvg(svg, { expectImage: false });
      assert.ok(svg.includes('stop-color="#1a56db"'));
    }

    for (const badSlug of ['', '../etc', 'slug<script>', 'a'.repeat(121), 'slug/barra']) {
      const res = await onRequestGet({
        params: { slug: badSlug },
        request: new Request('https://achadocerto.vip/og-image/invalid'),
      });
      assert.equal(res.status, 400);
      assertSecurityHeaders(res, { expectedCacheControl: 'no-store, max-age=0' });
    }
    testOk('4. Prototype keys and invalid slugs handled safely without caching');

    // 5. Middleware _middleware.js preservando CSP, CORS e no-store em resposta manipulada
    const mwValidRes = await ogMiddleware({
      next: () => onRequestGet({
        params: { slug: 'valid-mw' },
        request: new Request('https://achadocerto.vip/og-image/valid-mw?title=Ok&cat=Casa'),
      }),
    });
    assert.equal(mwValidRes.status, 200);
    assert.equal(mwValidRes.headers.get('access-control-allow-origin'), '*');
    assertSecurityHeaders(mwValidRes, {
      expectedCacheControl: 'public, max-age=86400, stale-while-revalidate=604800',
    });

    const mwBadImgUrl = new URL('https://achadocerto.vip/og-image/bad-mw');
    mwBadImgUrl.searchParams.set('img', 'https://evil.example/payload.png');
    const mwBadRes = await ogMiddleware({
      next: () => onRequestGet({
        params: { slug: 'bad-mw' },
        request: new Request(mwBadImgUrl.toString()),
      }),
    });
    assert.equal(mwBadRes.status, 200);
    assert.equal(mwBadRes.headers.get('access-control-allow-origin'), '*');
    assertSecurityHeaders(mwBadRes, { expectedCacheControl: 'no-store, max-age=0' });
    assertValidOgSvg(await mwBadRes.text(), { expectImage: false });
    testOk('5. Middleware preserves security headers, CORS, and no-store cache policy');

    // 6. Truncamento (>160 title / >32 cat -> no-store), Unicode boundary, 405, URL inválida e middleware sobre 400
    {
      const longTitleUrl = new URL('https://achadocerto.vip/og-image/trunc-title');
      longTitleUrl.searchParams.set('title', 'A'.repeat(161));
      const resLongTitleTrunc = await onRequestGet({
        params: { slug: 'trunc-title' },
        request: new Request(longTitleUrl.toString()),
      });
      assert.equal(resLongTitleTrunc.status, 200);
      assertSecurityHeaders(resLongTitleTrunc, { expectedCacheControl: 'no-store, max-age=0' });
      assertValidOgSvg(await resLongTitleTrunc.text(), { expectImage: false });

      const longCatUrl = new URL('https://achadocerto.vip/og-image/trunc-cat');
      longCatUrl.searchParams.set('cat', 'B'.repeat(33));
      const resLongCatTrunc = await onRequestGet({
        params: { slug: 'trunc-cat' },
        request: new Request(longCatUrl.toString()),
      });
      assert.equal(resLongCatTrunc.status, 200);
      assertSecurityHeaders(resLongCatTrunc, { expectedCacheControl: 'no-store, max-age=0' });
      assertValidOgSvg(await resLongCatTrunc.text(), { expectImage: false });

      // Emoji exatamente na fronteira de 38 code points não gera surrogate isolado
      const unicodeTitle = `${'A'.repeat(37)}🔥ProdutoTeste`;
      const unicodeUrl = new URL('https://achadocerto.vip/og-image/unicode-safe');
      unicodeUrl.searchParams.set('title', unicodeTitle);
      const resUnicode = await onRequestGet({
        params: { slug: 'unicode-safe' },
        request: new Request(unicodeUrl.toString()),
      });
      assert.equal(resUnicode.status, 200);
      const unicodeSvg = await resUnicode.text();
      assertValidOgSvg(unicodeSvg, { expectImage: false });
      assert.equal(/[\uD800-\uDFFF]/.test(unicodeSvg.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), false, 'Não pode haver surrogate UTF-16 isolado no SVG');

      // Métodos != GET retornam 405 com Allow: GET e no-store
      for (const method of ['POST', 'PUT', 'DELETE']) {
        const resMethod = await onRequest({
          params: { slug: 'method-test' },
          request: new Request('https://achadocerto.vip/og-image/method-test', { method }),
        });
        assert.equal(resMethod.status, 405);
        assert.equal(resMethod.headers.get('allow'), 'GET');
        assertSecurityHeaders(resMethod, { expectedCacheControl: 'no-store, max-age=0' });
      }

      // URL malformada retorna 400 com cabeçalhos de segurança e no-store
      const resBadUrl = await onRequestGet({
        params: { slug: 'bad-url' },
        request: { method: 'GET', url: 'not-a-valid-url' },
      });
      assert.equal(resBadUrl.status, 400);
      assertSecurityHeaders(resBadUrl, { expectedCacheControl: 'no-store, max-age=0' });

      // Middleware aplicado a uma resposta 400 (slug inválido)
      const mw400Res = await ogMiddleware({
        next: () => onRequestGet({
          params: { slug: '../invalid' },
          request: new Request('https://achadocerto.vip/og-image/invalid'),
        }),
      });
      assert.equal(mw400Res.status, 400);
      assert.equal(mw400Res.headers.get('access-control-allow-origin'), '*');
      assertSecurityHeaders(mw400Res, { expectedCacheControl: 'no-store, max-age=0' });

      testOk('6. Truncation no-store, Unicode code-point slicing, 405, invalid URL, and 400 middleware enforced');
    }

    assert.equal(externalFetchCalls, 0, `Expected 0 external fetch calls, got ${externalFetchCalls}`);
    console.log(`\nALL PASSED: ${passed}/6 groups | externalFetchCalls=${externalFetchCalls}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
