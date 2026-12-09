#!/usr/bin/env node
/**
 * test-shopee-client.mjs — Testes unitários offline do cliente Shopee GraphQL e link-tracker
 * Sem chamadas de rede, sem credenciais reais e sem escrita em disco.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildShopeeSignature,
  buildShopeeAuthHeader,
  fetchShopeeOffers,
  generateShopeeShortLink,
} from '../../shopee-service.js';
import {
  buildArticleTrackingId,
  createLinkRegistry,
  LINK_VALIDATION_STATES,
  ATTRIBUTION_STATES,
} from '../affiliate/link-tracker.js';

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name}: ${err.message}`);
  }
}

const FAKE_ENV = {
  SHOPEE_APP_ID: '1234567890',
  SHOPEE_APP_SECRET: 'fake-test-secret-do-not-use',
};

console.log('🧪 TESTES OFFLINE — Cliente Shopee GraphQL & Link Tracker');
console.log('='.repeat(60));

await runCase('Assinatura SHA256 e header Authorization determinísticos', async () => {
  const payloadStr = JSON.stringify({ query: '{ productOfferV2 { nodes { itemId } } }', variables: {} });
  const timestamp = 1700000000;
  const expected = crypto
    .createHash('sha256')
    .update(`${FAKE_ENV.SHOPEE_APP_ID}${timestamp}${payloadStr}${FAKE_ENV.SHOPEE_APP_SECRET}`, 'utf8')
    .digest('hex');

  const sig = buildShopeeSignature({
    appId: FAKE_ENV.SHOPEE_APP_ID,
    secret: FAKE_ENV.SHOPEE_APP_SECRET,
    timestamp,
    payloadStr,
  });
  assert.equal(sig, expected);

  const header = buildShopeeAuthHeader({
    appId: FAKE_ENV.SHOPEE_APP_ID,
    secret: FAKE_ENV.SHOPEE_APP_SECRET,
    payloadStr,
    timestamp,
  });
  assert.equal(header, `SHA256 Credential=${FAKE_ENV.SHOPEE_APP_ID},Timestamp=${timestamp},Signature=${expected}`);
});

await runCase('Query productOfferV2 retorna produto normalizado com imageUrl remota sem rede', async () => {
  let capturedPayload = null;
  let capturedAuth = null;

  const mockTransport = async (endpoint, payloadStr, headers) => {
    assert.equal(endpoint, 'https://open-api.affiliate.shopee.com.br/graphql');
    capturedPayload = JSON.parse(payloadStr);
    capturedAuth = headers.Authorization;
    return {
      status: 200,
      body: JSON.stringify({
        data: {
          productOfferV2: {
            pageInfo: { page: 1, limit: 5, hasNextPage: false },
            nodes: [
              {
                itemId: 987654321,
                shopId: 112233,
                productName: 'Aspirador Portátil Teste',
                productLink: 'https://shopee.com.br/Aspirador-i.112233.987654321',
                offerLink: 'https://s.shopee.com.br/mockOffer123',
                imageUrl: 'https://down-br.img.susercontent.com/file/mock-img.webp',
              },
            ],
          },
        },
      }),
    };
  };

  const result = await fetchShopeeOffers(
    { keyword: 'aspirador', page: 1, limit: 5 },
    { env: FAKE_ENV, transport: mockTransport, timestamp: 1700000000, queriedAt: '2026-12-08T00:00:00.000Z' }
  );

  assert.ok(capturedPayload.query.includes('productOfferV2'));
  assert.ok(capturedPayload.query.includes('imageUrl'));
  assert.ok(!capturedPayload.query.includes('price'));
  assert.ok(!capturedPayload.query.includes('commission'));
  assert.ok(capturedAuth.startsWith('SHA256 Credential=1234567890,Timestamp=1700000000,Signature='));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].itemId, '987654321');
  assert.equal(result.items[0].imageUrl, 'https://down-br.img.susercontent.com/file/mock-img.webp');
  assert.equal(result.items[0].affiliateUrl, 'https://s.shopee.com.br/mockOffer123');
});

await runCase('Geração de shortLink via mutation generateShortLink com mock', async () => {
  let capturedPayload = null;
  const mockTransport = async (_endpoint, payloadStr) => {
    capturedPayload = JSON.parse(payloadStr);
    return {
      status: 200,
      body: JSON.stringify({
        data: {
          generateShortLink: {
            shortLink: 'https://s.shopee.com.br/shortMock99',
          },
        },
      }),
    };
  };

  const shortLink = await generateShopeeShortLink(
    { originUrl: 'https://shopee.com.br/Produto-i.112233.987654321', subIds: ['artigo-teste'] },
    { env: FAKE_ENV, transport: mockTransport, timestamp: 1700000000 }
  );

  assert.ok(capturedPayload.query.includes('generateShortLink'));
  assert.equal(shortLink, 'https://s.shopee.com.br/shortMock99');
});

await runCase('Registro de link pelo link-tracker em memória e bloqueio de preço/segredo', async () => {
  const registry = createLinkRegistry();
  const trackingId = buildArticleTrackingId({
    articleSlug: 'aspirador-portatil-teste',
    marketplace: 'shopee',
    productId: '987654321',
  });

  const record = registry.registerLink({
    operationId: 'op-shopee-001',
    marketplace: 'shopee',
    productId: '987654321',
    shopId: '112233',
    productName: 'Aspirador Portátil Teste',
    articleSlug: 'aspirador-portatil-teste',
    trackingId,
    originalUrl: 'https://shopee.com.br/Aspirador-i.112233.987654321',
    affiliateUrl: 'https://s.shopee.com.br/shortMock99',
    generatedAt: '2026-12-08T00:00:00.000Z',
  });

  assert.equal(record.operationId, 'op-shopee-001');
  assert.equal(record.validationState, LINK_VALIDATION_STATES.LINK_GERADO);
  assert.equal(record.attributionState, ATTRIBUTION_STATES.ATRIBUICAO_NAO_VERIFICADA);

  assert.throws(() => {
    registry.registerLink({
      operationId: 'op-shopee-002',
      marketplace: 'shopee',
      productId: '987654321',
      productName: 'Aspirador',
      articleSlug: 'aspirador',
      trackingId,
      originalUrl: 'https://shopee.com.br/Aspirador-i.112233.987654321',
      affiliateUrl: 'https://s.shopee.com.br/shortMock99',
      price: '99.90',
    });
  }, /proibid/i);
});

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
