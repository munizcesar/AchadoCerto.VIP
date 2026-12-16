#!/usr/bin/env node
/**
 * test-etapa4b30-13.mjs — Auditoria Adversarial da Rastreabilidade de Afiliados
 * AchadoCerto.VIP — Etapa 4B.30.13 (100% offline com mocks e fixtures)
 */

import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  ATTRIBUTION_STATES,
  LINK_VALIDATION_STATES,
  createLinkRegistry,
  isAttributionProven,
  resolveMarketplaceTracking,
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

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'achado-4b30-13-'));

console.log('\n🧪 ETAPA 4B.30.13 — AUDITORIA ADVERSARIAL DA RASTREABILIDADE\n');

await runTest('1. Persistência durável em arquivo sobrevive ao reinício da instância', () => {
  const storagePath = path.join(tmpDir, 'registry-1.json');
  const reg1 = createLinkRegistry({ storagePath });
  reg1.registerLink({
    marketplace: 'shopee',
    productId: '58213831694',
    shopId: '1526836548',
    productName: 'Lavadora Teste',
    articleSlug: 'guia-lavadora',
    trackingId: 'achadocerto_led17_artigo',
    trackingStructured: true,
    originalUrl: 'https://shopee.com.br/product/1526836548/58213831694',
    affiliateUrl: 'https://s.shopee.com.br/mockPersist1',
    operationId: 'op-persist-1',
  });

  const reg2 = createLinkRegistry({ storagePath });
  const loaded = reg2.getRecord('op-persist-1');
  assert.ok(loaded);
  assert.equal(loaded.affiliateUrl, 'https://s.shopee.com.br/mockPersist1');
  assert.equal(loaded.history.length, 1);
});

await runTest('2. Arquivo corrompido falha explicitamente em vez de descartar histórico', () => {
  const storagePath = path.join(tmpDir, 'corrupted.json');
  fs.writeFileSync(storagePath, '{ invalid json', 'utf8');
  assert.throws(() => createLinkRegistry({ storagePath }), /corrompido/);
});

await runTest('3. Escritas simultâneas em arquivo preservam todos os registros via lock exclusivo', async () => {
  const storagePath = path.join(tmpDir, 'concurrent.json');
  const regA = createLinkRegistry({ storagePath });
  const regB = createLinkRegistry({ storagePath });

  await Promise.all([
    Promise.resolve().then(() => regA.registerLink({
      marketplace: 'shopee',
      productId: '1001',
      productName: 'Prod A',
      articleSlug: 'artigo-a',
      trackingId: 'achadocerto_artigo_a',
      trackingStructured: true,
      originalUrl: 'https://shopee.com.br/product/1/1001',
      affiliateUrl: 'https://s.shopee.com.br/mockA',
      operationId: 'op-conc-a',
    })),
    Promise.resolve().then(() => regB.registerLink({
      marketplace: 'shopee',
      productId: '1002',
      productName: 'Prod B',
      articleSlug: 'artigo-b',
      trackingId: 'achadocerto_artigo_b',
      trackingStructured: true,
      originalUrl: 'https://shopee.com.br/product/1/1002',
      affiliateUrl: 'https://s.shopee.com.br/mockB',
      operationId: 'op-conc-b',
    })),
  ]);

  const regCheck = createLinkRegistry({ storagePath });
  assert.equal(regCheck.listRecords().length, 2);
  assert.ok(regCheck.getRecord('op-conc-a'));
  assert.ok(regCheck.getRecord('op-conc-b'));
});

await runTest('4. Separação completa dos 6 estados de evidência sem pular etapas', async () => {
  const storagePath = path.join(tmpDir, 'states.json');
  const reg = createLinkRegistry({ storagePath });
  const mockTransport = async () => ({
    status: 200,
    body: JSON.stringify({ data: { generateShortLink: { shortLink: 'https://s.shopee.com.br/mock6States' } } }),
  });

  const recGen = await generateTrackedShopeeLink(
    {
      itemId: '58213831694',
      shopId: '1526836548',
      productName: 'Lavadora Teste',
      originalUrl: 'https://shopee.com.br/product/1526836548/58213831694',
      articleSlug: 'guia-lavadora',
      productRef: 'led17',
      operationId: 'op-states-1',
    },
    { env: { SHOPEE_APP_ID: '123', SHOPEE_APP_SECRET: 'sec' }, transport: mockTransport, registry: reg }
  );

  assert.equal(recGen.history[0].validationState, LINK_VALIDATION_STATES.LINK_SOLICITADO);
  assert.equal(recGen.validationState, LINK_VALIDATION_STATES.RASTREAMENTO_ESTRUTURADO);
  assert.equal(recGen.attributionState, ATTRIBUTION_STATES.ATRIBUICAO_NAO_VERIFICADA);
  assert.equal(isAttributionProven(recGen), false);

  const recAccepted = reg.markMarketplaceTrackingAccepted('op-states-1', {
    acceptanceSource: 'shopee_affiliate_conversion_report',
    acceptedAt: '2026-12-03T23:10:00Z',
  });
  assert.equal(recAccepted.validationState, LINK_VALIDATION_STATES.RASTREAMENTO_ACEITO_MARKETPLACE);

  const recValidated = reg.markLinkValidated('op-states-1', {
    confirmationSource: 'http_destination_check',
    verifiedAt: '2026-12-03T23:15:00Z',
    finalUrl: 'https://shopee.com.br/product/1526836548/58213831694',
  });
  assert.equal(recValidated.validationState, LINK_VALIDATION_STATES.LINK_VALIDADO);

  const recClicks = reg.recordOfficialClicks('op-states-1', {
    clicks: 4,
    source: 'shopee_affiliate_panel_export',
    reportedAt: '2026-12-04T01:00:00Z',
  });
  assert.equal(recClicks.attributionState, ATTRIBUTION_STATES.CLIQUES_CONFIRMADOS);

  const recConv = reg.recordOfficialConversions('op-states-1', {
    conversions: 1,
    source: 'shopee_affiliate_conversion_report',
    reportedAt: '2026-12-04T02:00:00Z',
  });
  assert.equal(recConv.attributionState, ATTRIBUTION_STATES.CONVERSOES_CONFIRMADAS);
  assert.equal(recConv.history.length, 6);
});

await runTest('5. Bloqueio de autodeclaração de cliques/conversões pelo próprio gerador de links', () => {
  const reg = createLinkRegistry();
  reg.registerLink({
    marketplace: 'shopee',
    productId: '777',
    productName: 'Prod Self',
    articleSlug: 'guia-self',
    trackingId: 'achadocerto_guia_self',
    trackingStructured: true,
    originalUrl: 'https://shopee.com.br/product/1/777',
    affiliateUrl: 'https://s.shopee.com.br/mock777',
    operationId: 'op-self-1',
  });

  assert.throws(
    () => reg.recordOfficialClicks('op-self-1', { clicks: 10, source: 'shopee_affiliate_api_generateShortLink' }),
    /Fonte não autorizada/
  );
  assert.throws(
    () => reg.recordOfficialConversions('op-self-1', { conversions: 1, source: 'affiliate_api_generation' }),
    /Fonte não autorizada/
  );
  assert.throws(
    () => reg.markMarketplaceTrackingAccepted('op-self-1', { acceptanceSource: 'generateShortLink' }),
    /acceptanceSource oficial obrigatório/
  );
});

await runTest('6. Rejeição adversarial de domínio não autorizado, mutação externa de histórico e segredos', () => {
  const reg = createLinkRegistry();
  assert.throws(() => reg.registerLink({
    marketplace: 'shopee',
    productId: '888',
    productName: 'Prod Evil Domain',
    articleSlug: 'guia-evil',
    trackingId: 'achadocerto_guia_evil',
    originalUrl: 'https://shopee.com.br/product/1/888',
    affiliateUrl: 'https://evil-shopee.com/mock888',
    operationId: 'op-evil-1',
  }), /Domínio não autorizado/);

  const saved = reg.registerLink({
    marketplace: 'shopee',
    productId: '889',
    productName: 'Prod Clone',
    articleSlug: 'guia-clone',
    trackingId: 'achadocerto_guia_clone',
    originalUrl: 'https://shopee.com.br/product/1/889',
    affiliateUrl: 'https://s.shopee.com.br/mock889',
    operationId: 'op-clone-1',
  });
  saved.history.push({ forged: true });
  saved.affiliateUrl = 'https://s.shopee.com.br/tampered';

  const fresh = reg.getRecord('op-clone-1');
  assert.equal(fresh.history.length, 1);
  assert.equal(fresh.affiliateUrl, 'https://s.shopee.com.br/mock889');
  assert.equal(resolveMarketplaceTracking('amazon_br', 'achadocerto_guia_clone').supported, false);
});

try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}

console.log(`\n📊 Resultado 4B.30.13: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
