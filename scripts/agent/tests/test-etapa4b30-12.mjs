#!/usr/bin/env node
/**
 * test-etapa4b30-12.mjs — Rastreabilidade e Comprovação dos Links de Afiliado
 * AchadoCerto.VIP — Etapa 4B.30.12 (100% offline com mocks e fixtures)
 */

import assert from 'assert/strict';

import {
  ATTRIBUTION_STATES,
  LINK_VALIDATION_STATES,
  buildArticleTrackingId,
  createLinkRegistry,
  isAttributionProven,
  resolveMarketplaceTracking,
  validateTrackingId,
} from '../affiliate/link-tracker.js';
import { generateTrackedShopeeLink } from '../connectors/shopee-connector.js';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name} — ${err.message}`);
  }
}

const TEST_ENV = {
  SHOPEE_APP_ID: '123456',
  SHOPEE_APP_SECRET: 'mock-secret-never-logged',
};

console.log('\n🧪 ETAPA 4B.30.12 — RASTREABILIDADE DE LINKS DE AFILIADO\n');

await runTest('1. Geração de identificador estável e legível por artigo', () => {
  assert.equal(
    buildArticleTrackingId({ articleSlug: 'guia-lavadora', productRef: '' }),
    'achadocerto_guia_lavadora'
  );
  assert.equal(
    buildArticleTrackingId({ articleSlug: 'artigo', productRef: 'led17' }),
    'achadocerto_led17_artigo'
  );
  assert.throws(() => validateTrackingId('id?com=param'), /trackingId inválido/);
});

await runTest('2. Associação correta entre produto, artigo e marketplace via conector Shopee mockado', async () => {
  const registry = createLinkRegistry();
  let capturedVars = null;

  const mockTransport = async (_endpoint, payloadStr) => {
    const body = JSON.parse(payloadStr);
    capturedVars = body.variables;
    return {
      status: 200,
      body: JSON.stringify({
        data: {
          generateShortLink: {
            shortLink: 'https://s.shopee.com.br/mockShortLed17',
          },
        },
      }),
    };
  };

  const rec = await generateTrackedShopeeLink(
    {
      itemId: '58213831694',
      shopId: '1526836548',
      productName: 'Lavadora Exemplo 17kg',
      originalUrl: 'https://shopee.com.br/product/1526836548/58213831694',
      articleSlug: 'guia-lavadora',
      productRef: 'led17',
      operationId: 'op-mock-001',
    },
    { env: TEST_ENV, transport: mockTransport, registry, generatedAt: '2026-12-03T22:50:00Z' }
  );

  assert.deepEqual(capturedVars.input.subIds, ['achadocerto_led17_guia_lavadora']);
  assert.equal(rec.marketplace, 'shopee');
  assert.equal(rec.productId, '58213831694');
  assert.equal(rec.shopId, '1526836548');
  assert.equal(rec.articleSlug, 'guia-lavadora');
  assert.equal(rec.trackingId, 'achadocerto_led17_guia_lavadora');
  assert.equal(rec.affiliateUrl, 'https://s.shopee.com.br/mockShortLed17');
});

await runTest('3. Registro de link retornado pela API com estado estruturado inicial', () => {
  const registry = createLinkRegistry();
  const rec = registry.registerLink({
    marketplace: 'shopee',
    productId: '999001',
    shopId: '888001',
    productName: 'Produto Teste',
    articleSlug: 'guia-cozinha',
    trackingId: 'achadocerto_guia_cozinha',
    trackingStructured: true,
    originalUrl: 'https://shopee.com.br/product/888001/999001',
    affiliateUrl: 'https://s.shopee.com.br/mockShort999',
    operationId: 'op-mock-002',
    generatedAt: '2026-12-03T22:51:00Z',
  });

  assert.equal(rec.validationState, LINK_VALIDATION_STATES.RASTREAMENTO_ESTRUTURADO);
  assert.equal(rec.attributionState, ATTRIBUTION_STATES.ATRIBUICAO_NAO_VERIFICADA);
});

await runTest('4. Rejeição de registro sem identificadores obrigatórios', () => {
  const registry = createLinkRegistry();
  assert.throws(() => registry.registerLink({
    marketplace: 'shopee',
    productName: 'Sem IDs',
    articleSlug: 'guia-cozinha',
    trackingId: 'achadocerto_guia_cozinha',
    originalUrl: 'https://shopee.com.br/product/1/2',
    affiliateUrl: 'https://s.shopee.com.br/x',
    operationId: 'op-bad-1',
  }), /productId/);

  assert.throws(() => registry.registerLink({
    marketplace: 'shopee',
    productId: '2',
    productName: 'Sem Slug',
    trackingId: 'achadocerto_x',
    originalUrl: 'https://shopee.com.br/product/1/2',
    affiliateUrl: 'https://s.shopee.com.br/x',
    operationId: 'op-bad-2',
  }), /articleSlug/);
});

await runTest('5. Separação estrita entre LINK_GERADO e atribuição comprovada', () => {
  const registry = createLinkRegistry();
  const rec = registry.registerLink({
    marketplace: 'shopee',
    productId: '100',
    productName: 'Produto Sem Atribuição',
    articleSlug: 'guia-eletrodomesticos',
    trackingId: 'achadocerto_guia_eletrodomesticos',
    trackingStructured: false,
    originalUrl: 'https://shopee.com.br/product/1/100',
    affiliateUrl: 'https://s.shopee.com.br/mock100',
    operationId: 'op-mock-003',
  });

  assert.equal(rec.validationState, LINK_VALIDATION_STATES.LINK_GERADO);
  assert.equal(rec.attributionState, ATTRIBUTION_STATES.ATRIBUICAO_NAO_VERIFICADA);
  assert.equal(isAttributionProven(rec), false);
});

await runTest('6. Registro de cliques com origem oficial', () => {
  const registry = createLinkRegistry();
  registry.registerLink({
    marketplace: 'shopee',
    productId: '101',
    productName: 'Produto Cliques',
    articleSlug: 'guia-lavadora',
    trackingId: 'achadocerto_guia_lavadora',
    trackingStructured: true,
    originalUrl: 'https://shopee.com.br/product/1/101',
    affiliateUrl: 'https://s.shopee.com.br/mock101',
    operationId: 'op-mock-004',
  });

  assert.throws(
    () => registry.recordOfficialClicks('op-mock-004', { clicks: 12, source: '' }),
    /Fonte oficial obrigatória/
  );

  const updated = registry.recordOfficialClicks('op-mock-004', {
    clicks: 12,
    source: 'shopee_affiliate_panel_export',
    reportedAt: '2026-12-04T02:00:00Z',
  });

  assert.equal(updated.attributionState, ATTRIBUTION_STATES.CLIQUES_CONFIRMADOS);
  assert.equal(updated.attribution.clicks, 12);
  assert.equal(updated.attribution.source, 'shopee_affiliate_panel_export');
  assert.equal(isAttributionProven(updated), true);
});

await runTest('7. Registro de conversões com origem oficial', () => {
  const registry = createLinkRegistry();
  registry.registerLink({
    marketplace: 'shopee',
    productId: '102',
    productName: 'Produto Conversão',
    articleSlug: 'guia-lavadora',
    trackingId: 'achadocerto_guia_lavadora',
    trackingStructured: true,
    originalUrl: 'https://shopee.com.br/product/1/102',
    affiliateUrl: 'https://s.shopee.com.br/mock102',
    operationId: 'op-mock-005',
  });

  const validated = registry.markLinkValidated('op-mock-005', {
    confirmationSource: 'http_destination_check',
    verifiedAt: '2026-12-03T23:00:00Z',
    finalUrl: 'https://shopee.com.br/product/1/102',
  });
  assert.equal(validated.validationState, LINK_VALIDATION_STATES.LINK_VALIDADO);

  const converted = registry.recordOfficialConversions('op-mock-005', {
    conversions: 2,
    source: 'shopee_affiliate_conversion_report',
    reportedAt: '2026-12-04T03:00:00Z',
    orderIds: ['ORD-1', 'ORD-2'],
  });
  assert.equal(converted.attributionState, ATTRIBUTION_STATES.CONVERSOES_CONFIRMADAS);
  assert.equal(converted.attribution.conversions, 2);
  assert.deepEqual(converted.attribution.orderIds, ['ORD-1', 'ORD-2']);
});

await runTest('8. Proteção contra exposição de credenciais, tokens e campos comerciais proibidos', () => {
  const registry = createLinkRegistry();
  assert.throws(() => registry.registerLink({
    marketplace: 'shopee',
    productId: '103',
    productName: 'Produto Segredo',
    articleSlug: 'guia-casa',
    trackingId: 'achadocerto_guia_casa',
    originalUrl: 'https://shopee.com.br/product/1/103',
    affiliateUrl: 'https://s.shopee.com.br/mock103',
    operationId: 'op-bad-sec',
    secret: 'nao-permitido',
  }), /Campo proibido/);

  assert.throws(() => registry.registerLink({
    marketplace: 'shopee',
    productId: '104',
    productName: 'Produto Preço',
    articleSlug: 'guia-casa',
    trackingId: 'achadocerto_guia_casa',
    originalUrl: 'https://shopee.com.br/product/1/104',
    affiliateUrl: 'https://s.shopee.com.br/mock104',
    operationId: 'op-bad-price',
    price: 2500,
  }), /Campo proibido/);
});

await runTest('9. Preservação do histórico append-only e bloqueio de sobrescrita', () => {
  const registry = createLinkRegistry();
  registry.registerLink({
    marketplace: 'shopee',
    productId: '105',
    productName: 'Produto Histórico',
    articleSlug: 'guia-casa',
    trackingId: 'achadocerto_guia_casa',
    trackingStructured: true,
    originalUrl: 'https://shopee.com.br/product/1/105',
    affiliateUrl: 'https://s.shopee.com.br/mock105',
    operationId: 'op-hist-1',
    generatedAt: '2026-12-03T22:55:00Z',
  });

  assert.throws(() => registry.registerLink({
    marketplace: 'shopee',
    productId: '105',
    productName: 'Sobrescrita',
    articleSlug: 'guia-casa',
    trackingId: 'achadocerto_guia_casa',
    originalUrl: 'https://shopee.com.br/product/1/105',
    affiliateUrl: 'https://s.shopee.com.br/outra',
    operationId: 'op-hist-1',
  }), /sobrescrita bloqueada/);

  registry.markLinkValidated('op-hist-1', { confirmationSource: 'manual_audit', verifiedAt: '2026-12-03T23:00:00Z' });
  registry.recordOfficialClicks('op-hist-1', { clicks: 5, source: 'shopee_affiliate_panel_export', reportedAt: '2026-12-04T01:00:00Z' });
  registry.recordOfficialConversions('op-hist-1', { conversions: 1, source: 'shopee_affiliate_conversion_report', reportedAt: '2026-12-04T02:00:00Z' });

  const finalRec = registry.getRecord('op-hist-1');
  assert.equal(finalRec.history.length, 4);
  assert.equal(finalRec.affiliateUrl, 'https://s.shopee.com.br/mock105');
});

await runTest('10. Compatibilidade com conectores futuros (Amazon, Mercado Livre e outros)', () => {
  const amz = resolveMarketplaceTracking('amazon_br', 'achadocerto_guia_casa');
  assert.equal(amz.supported, false);
  assert.equal(amz.mechanism, 'ascsubtag_unimplemented');

  const meli = resolveMarketplaceTracking('mercadolivre', 'achadocerto_guia_casa');
  assert.equal(meli.supported, false);
  assert.equal(meli.mechanism, 'none_verified');

  const registry = createLinkRegistry();
  const amzRec = registry.registerLink({
    marketplace: 'amazon_br',
    productId: 'B08TEST123',
    productName: 'Produto Amazon Futuro',
    articleSlug: 'guia-casa',
    trackingId: 'achadocerto_guia_casa',
    trackingMechanism: 'ascsubtag_unimplemented',
    trackingStructured: false,
    originalUrl: 'https://www.amazon.com.br/dp/B08TEST123',
    affiliateUrl: 'https://www.amazon.com.br/dp/B08TEST123?tag=altivita-20',
    operationId: 'op-amz-1',
  });
  assert.equal(amzRec.trackingMechanism, 'ascsubtag_unimplemented');
  assert.equal(amzRec.validationState, LINK_VALIDATION_STATES.LINK_GERADO);
});

console.log(`\n📊 Resultado 4B.30.12: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
