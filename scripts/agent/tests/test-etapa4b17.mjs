#!/usr/bin/env node
/**
 * test-etapa4b17.mjs — Testes Offline da Etapa 4B.17
 * (Conector Shopee, Contrato Comum, Descoberta e Seleção em Dry-Run)
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b17.mjs
 *
 * Sem chamadas externas reais, sem escrita em catálogo/blog, sem geração de artigos.
 */

import assert from 'assert/strict';

import {
  assertConnectorInterface,
  classifyProductVsAccessory,
  createEditorialProductCandidate,
  findForbiddenCommercialFields,
} from '../connectors/connector-contract.js';
import {
  shopeeConnector,
  normalizeShopeeItem,
  validateShopeeLinks,
  searchShopeeByKeyword,
} from '../connectors/shopee-connector.js';
import {
  createConnectorRegistry,
  discoverAcrossConnectors,
} from '../connectors/connector-registry.js';
import {
  runProductDiscoveryDryRun,
  evaluateEditorialCandidate,
  evaluateInformationalTopicReadiness,
} from '../discovery/product-discovery.js';
import {
  validateMarketplaceAffiliateUrl,
  buildAmazonAffiliateUrl,
} from '../affiliate/link-builder.js';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ❌ ${name} — ${err.message}`);
  }
}

const TEST_ENV = {
  SHOPEE_APP_ID: '123456',
  SHOPEE_APP_SECRET: 'test-secret-etapa4b17',
};

function makeMockTransport(nodesByKeyword) {
  return async (_endpoint, payloadStr) => {
    const body = JSON.parse(payloadStr);
    const kw = body?.variables?.keyword || '';
    const nodes = nodesByKeyword[kw] || [];
    return {
      status: 200,
      body: JSON.stringify({
        data: {
          productOfferV2: {
            pageInfo: { page: 1, limit: 10, hasNextPage: false },
            nodes,
          },
        },
      }),
    };
  };
}

console.log('\n🧪 ETAPA 4B.17 — TESTES OFFLINE DE CONECTORES E DESCOBERTA DRY-RUN');

await runTest('1. Contrato comum de conectores aceita Shopee e rejeita interface incompleta', async () => {
  assert.equal(assertConnectorInterface(shopeeConnector), true);
  assert.throws(() => assertConnectorInterface({ marketplace: 'fake' }), /searchByKeyword/);
});

await runTest('2. Conector Shopee isolado normaliza item preservando itemId, shopId, proveniência e sem loja oficial presumida', async () => {
  const rawNode = {
    itemId: '40611617242',
    shopId: '1296760327',
    productName: 'Panela de Pressão Elétrica Mondial Digital Master Cooker 5L 14 Funções 900W Preto/Inox 127V - PE-38',
    productLink: 'https://shopee.com.br/product/1296760327/40611617242',
    offerLink: 'https://s.shopee.com.br/6An3hBP16K',
    imageUrl: 'https://down-br.img.susercontent.com/file/br-11134207-example.jpg',
  };

  const cand = normalizeShopeeItem(rawNode, { queriedAt: '2026-12-02T21:00:00Z' });
  assert.equal(cand.candidateId, 'shopee:40611617242');
  assert.equal(cand.marketplace, 'shopee');
  assert.equal(cand.externalIds.primaryId, '40611617242');
  assert.equal(cand.externalIds.sellerId, '1296760327');
  assert.equal(cand.links.validated, true);
  assert.equal(cand.media.licenseVerified, false);
  assert.equal(cand.media.matchVerified, false);
  assert.equal(cand.provenance.sellerDeclared.isOfficialStoreVerified, false);
  assert.equal(cand.provenance.manufacturerSpecsVerified, false);
  assert.equal(cand.provenance.marketplaceData.queriedAt, '2026-12-02T21:00:00Z');
  assert.deepEqual(findForbiddenCommercialFields(cand), []);
});

await runTest('3. Validação de links rejeita credenciais embutidas, portas não padrão e mistura de marketplace', async () => {
  const ok = validateShopeeLinks({
    originalUrl: 'https://shopee.com.br/product/1296760327/40611617242',
    affiliateUrl: 'https://s.shopee.com.br/6An3hBP16K',
  });
  assert.equal(ok.valid, true);

  const withCreds = validateShopeeLinks({
    affiliateUrl: 'https://user:pass@s.shopee.com.br/6An3hBP16K',
  });
  assert.equal(withCreds.valid, false);

  const withPort = validateShopeeLinks({
    affiliateUrl: 'https://s.shopee.com.br:8443/6An3hBP16K',
  });
  assert.equal(withPort.valid, false);

  const mixedAmazon = validateShopeeLinks({
    affiliateUrl: 'https://www.amazon.com.br/dp/B09XYZ1234?tag=altivita-20',
  });
  assert.equal(mixedAmazon.valid, false);
});

await runTest('4. Dados incompletos são rejeitados na normalização e na busca', async () => {
  assert.throws(
    () => normalizeShopeeItem({ itemId: '', productName: 'Sem ID', offerLink: 'https://s.shopee.com.br/abc' }),
    /itemId/
  );
  assert.throws(
    () => normalizeShopeeItem({ itemId: '111', productName: '', offerLink: 'https://s.shopee.com.br/abc' }),
    /productName/
  );
  assert.throws(
    () => normalizeShopeeItem({ itemId: '111', productName: 'Sem Link', offerLink: '' }),
    /link de afiliado/
  );

  const transport = makeMockTransport({
    'panela eletrica': [
      {
        itemId: '222',
        shopId: '999',
        productName: 'Panela Elétrica Exemplo PE-10 127V',
        productLink: 'https://shopee.com.br/product/999/222',
        offerLink: 'https://s.shopee.com.br/valido123',
        imageUrl: 'https://down-br.img.susercontent.com/file/ok.jpg',
      },
    ],
  });

  const res = await searchShopeeByKeyword(
    { keyword: 'panela eletrica' },
    { env: TEST_ENV, transport, queriedAt: '2026-12-02T21:00:00Z' }
  );

  assert.equal(res.ok, true);
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].externalIds.primaryId, '222');

  const emptyRes = await searchShopeeByKeyword(
    { keyword: '   ' },
    { env: TEST_ENV, transport }
  );
  assert.equal(emptyRes.ok, false);
});

await runTest('5. Separação entre produto completo e acessório/peça de reposição', async () => {
  const prod = classifyProductVsAccessory('Panela de Pressão Elétrica Mondial PE-38 5L 900W 127V');
  assert.equal(prod.isAccessoryOrPart, false);

  const ring = classifyProductVsAccessory('Anel de Vedação para Panela de Pressão Elétrica 5L');
  assert.equal(ring.isAccessoryOrPart, true);

  const cover = classifyProductVsAccessory('Capa para Air Fryer 4L Impermeável');
  assert.equal(cover.isAccessoryOrPart, true);
});

await runTest('6. Ausência estrita de preço e comissão no modelo editorial', async () => {
  const dirty = {
    marketplace: 'shopee',
    externalIds: { primaryId: '123', sellerId: '456' },
    title: 'Produto Teste X-10',
    price: 'R$ 199,90',
    commissionRate: 0.08,
  };
  assert.deepEqual(findForbiddenCommercialFields(dirty).sort(), ['commissionRate', 'price']);

  const cand = createEditorialProductCandidate({
    marketplace: 'generic_future',
    externalIds: { primaryId: 'ABC123' },
    title: 'Produto Genérico M-20 220V',
    links: { affiliateUrl: 'https://example.com/p', validated: true },
  });
  assert.equal('price' in cand, false);
  assert.equal('commission' in cand, false);
  assert.deepEqual(findForbiddenCommercialFields(cand), []);
});

await runTest('7. Duplicidade na mesma consulta, entre palavras-chave e contra acervo existente', async () => {
  const nodePE38 = {
    itemId: '40611617242',
    shopId: '1296760327',
    productName: 'Panela de Pressão Elétrica Mondial Digital Master Cooker 5L 900W 127V - PE-38',
    productLink: 'https://shopee.com.br/product/1296760327/40611617242',
    offerLink: 'https://s.shopee.com.br/6An3hBP16K',
    imageUrl: 'https://down-br.img.susercontent.com/file/pe38.jpg',
  };
  const nodeRing = {
    itemId: '99999999999',
    shopId: '1296760327',
    productName: 'Anel de Vedação para Panela de Pressão Elétrica Mondial 5L',
    productLink: 'https://shopee.com.br/product/1296760327/99999999999',
    offerLink: 'https://s.shopee.com.br/anel123',
    imageUrl: 'https://down-br.img.susercontent.com/file/anel.jpg',
  };

  const transport = makeMockTransport({
    'panela de pressao eletrica mondial': [nodePE38, nodePE38, nodeRing],
    'mondial pe-38': [nodePE38],
  });

  const report = await runProductDiscoveryDryRun({
    keywords: ['panela de pressao eletrica mondial', 'mondial pe-38'],
    perConnectorOptions: { shopee: { env: TEST_ENV, transport, queriedAt: '2026-12-02T21:00:00Z' } },
  });

  assert.equal(report.mode, 'dry-run');
  assert.equal(report.sideEffects.articlesGenerated, false);
  assert.equal(report.sideEffects.published, false);
  assert.equal(report.selected.length, 1);
  assert.equal(report.accessoriesSeparated.length, 1);
  assert.equal(report.selected[0].evaluation.trendProven, false);

  // Contra inventário já existente deve rejeitar por duplicidade
  const dupEval = evaluateEditorialCandidate(report.selected[0].candidate, {
    keyword: 'mondial pe-38',
    existingInventory: [{ marketplace: 'shopee', primaryId: '40611617242' }],
  });
  assert.equal(dupEval.decision, 'REJEITAR');
  assert.equal(dupEval.rejectionCategory, 'DUPLICADO');
});

await runTest('8. Falha de um conector não interrompe os demais conectores', async () => {
  const failingConnector = {
    marketplace: 'conector_instavel',
    async searchByKeyword() {
      throw new Error('Timeout simulado de rede');
    },
    validateLinks() {
      return { valid: false };
    },
    normalizeItem(item) {
      return item;
    },
  };

  const registry = createConnectorRegistry([failingConnector, shopeeConnector]);
  const transport = makeMockTransport({
    'umidificador de ar': [
      {
        itemId: '555001',
        shopId: '777',
        productName: 'Umidificador de Ar Ultrassônico Dellamed D-200 2.3L Bivolt',
        productLink: 'https://shopee.com.br/product/777/555001',
        offerLink: 'https://s.shopee.com.br/umid200',
        imageUrl: 'https://down-br.img.susercontent.com/file/umid.jpg',
      },
    ],
  });

  const res = await discoverAcrossConnectors({
    keywords: ['umidificador de ar'],
    connectors: registry.list(),
    perConnectorOptions: { shopee: { env: TEST_ENV, transport } },
  });

  assert.equal(res.connectorErrors.length, 1);
  assert.equal(res.connectorErrors[0].marketplace, 'conector_instavel');
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].marketplace, 'shopee');
});

await runTest('9. Compatibilidade com fluxo Amazon existente e pautas informativas sem produto', async () => {
  const amazonUrl = buildAmazonAffiliateUrl('B09XYZ1234', 'altivita-20');
  const amazonValid = validateMarketplaceAffiliateUrl(amazonUrl, {
    marketplace: 'amazon',
    expectedTag: 'altivita-20',
  });
  assert.equal(amazonValid.valid, true);

  const infoTopic = evaluateInformationalTopicReadiness({
    topic: 'Como funciona a panela de pressão elétrica e quais limites observar',
    hasVerifiableSources: true,
  });
  assert.equal(infoTopic.ready, true);
  assert.equal(infoTopic.requiresAffiliateProduct, false);
});

await runTest('10. Hardening de lote: 2 válidos, 1 válido + 1 malformado, lote todo malformado, vazio e erro GraphQL', async () => {
  const validA = {
    itemId: '1001',
    shopId: '501',
    productName: 'Panela Elétrica Modelo A-10 127V',
    productLink: 'https://shopee.com.br/product/501/1001',
    offerLink: 'https://s.shopee.com.br/validA',
    imageUrl: 'https://down-br.img.susercontent.com/file/a.jpg',
  };
  const validB = {
    itemId: '1002',
    shopId: '502',
    productName: 'Panela Elétrica Modelo B-20 220V',
    productLink: 'https://shopee.com.br/product/502/1002',
    offerLink: 'https://s.shopee.com.br/validB',
    imageUrl: 'https://down-br.img.susercontent.com/file/b.jpg',
  };
  const malformed = {
    itemId: 'bad-id',
    shopId: '503',
    productName: '',
    offerLink: '',
  };

  const transportBatch = makeMockTransport({
    'dois validos': [validA, validB],
    'misto': [validA, malformed],
    'todo malformado': [malformed, { itemId: '', productName: 'Sem ID', offerLink: 'https://s.shopee.com.br/x' }],
    'vazio': [],
  });

  // Lote com dois válidos
  const r2 = await searchShopeeByKeyword({ keyword: 'dois validos' }, { env: TEST_ENV, transport: transportBatch });
  assert.equal(r2.ok, true);
  assert.equal(r2.candidates.length, 2);
  assert.equal(r2.rejectedRecords.length, 0);

  // Lote misto: preserva o válido e rejeita apenas o malformado
  const rMix = await searchShopeeByKeyword({ keyword: 'misto' }, { env: TEST_ENV, transport: transportBatch });
  assert.equal(rMix.ok, true);
  assert.equal(rMix.candidates.length, 1);
  assert.equal(rMix.candidates[0].externalIds.primaryId, '1001');
  assert.equal(rMix.rejectedRecords.length, 1);
  assert.equal(rMix.rejectedRecords[0].primaryId, 'bad-id');

  // Lote inteiramente malformado
  const rAllBad = await searchShopeeByKeyword({ keyword: 'todo malformado' }, { env: TEST_ENV, transport: transportBatch });
  assert.equal(rAllBad.ok, true);
  assert.equal(rAllBad.candidates.length, 0);
  assert.equal(rAllBad.rejectedRecords.length, 2);

  // Resposta vazia
  const rEmpty = await searchShopeeByKeyword({ keyword: 'vazio' }, { env: TEST_ENV, transport: transportBatch });
  assert.equal(rEmpty.ok, true);
  assert.equal(rEmpty.candidates.length, 0);
  assert.equal(rEmpty.rejectedRecords.length, 0);

  // Erro GraphQL não é ocultado
  const transportGraphqlErr = async () => ({
    status: 200,
    body: JSON.stringify({ errors: [{ message: 'System Error [10000]' }] }),
  });
  const rErr = await searchShopeeByKeyword({ keyword: 'erro' }, { env: TEST_ENV, transport: transportGraphqlErr });
  assert.equal(rErr.ok, false);
  assert.match(rErr.error, /System Error \[10000\]/);
  assert.equal(rErr.candidates.length, 0);
});

await runTest('11. Etapa 4B.17.2: acessórios (reais/sintéticos), produto com acessório no título e separação Score vs Validação', async () => {
  // Casos positivos (devem ser separados como acessório/peça)
  const caboReal = classifyProductVsAccessory(
    'Cabo De Força Para Panela Pressão Elétrica Mondial Pratic Cook Pe-09 Pe-38 Pe-39'
  );
  assert.equal(caboReal.isAccessoryOrPart, true);

  const valvulaSintetica = classifyProductVsAccessory(
    '[SINTÉTICO] Válvula de Segurança de Reposição para Panela Elétrica PE-38'
  );
  assert.equal(valvulaSintetica.isAccessoryOrPart, true);

  const tampaSintetica = classifyProductVsAccessory(
    '[SINTÉTICO] Tampa Avulsa com Borracha de Vedação para Panela Elétrica 5L'
  );
  assert.equal(tampaSintetica.isAccessoryOrPart, true);

  // Casos negativos (produtos completos — NÃO podem ser classificados como acessório)
  const panelaReal = classifyProductVsAccessory(
    'Panela de Pressão Elétrica Mondial Digital Master Cooker 5L 14 Funções 900W Preto/Inox 127V - PE-38'
  );
  assert.equal(panelaReal.isAccessoryOrPart, false);

  const panelaComAcessorioNoTitulo = classifyProductVsAccessory(
    '[SINTÉTICO] Panela de Pressão Elétrica Mondial PE-38 5L 127V com Válvula de Segurança, Tampa Removível e Copo Medidor'
  );
  assert.equal(panelaComAcessorioNoTitulo.isAccessoryOrPart, false);

  // Produto real sem voltagem declarada + loja não verificada + imagem sem licença + alto potencial editorial
  const candSemVoltagem = normalizeShopeeItem({
    itemId: '58272609659',
    shopId: '445820015',
    productName: 'Panela de Pressão Elétrica Mondial Master Cooker 5L 900W PE-38',
    productLink: 'https://shopee.com.br/product/445820015/58272609659',
    offerLink: 'https://s.shopee.com.br/3qP8utpMR5',
    imageUrl: 'https://cf.shopee.com.br/file/br-11134207-820m5-mvby66rh4fepf1',
  });

  const evalSemVoltagem = evaluateEditorialCandidate(candSemVoltagem, {
    keyword: 'Panela de Pressão Elétrica Mondial PE-38',
  });

  // Alto potencial editorial (oportunidade), mas validação BLOQUEADA por pendências explícitas
  assert.equal(evalSemVoltagem.decision, 'PRODUZIR');
  assert.ok(evalSemVoltagem.opportunityScore >= 90);
  assert.equal(evalSemVoltagem.validationState.readyForPublication, false);
  assert.equal(evalSemVoltagem.validationState.publicationGate, 'BLOQUEADO_POR_VALIDACAO');
  assert.equal(evalSemVoltagem.validationState.checks.variantAndVoltage, 'missing');
  assert.equal(evalSemVoltagem.validationState.checks.storeStatus, 'unverified');
  assert.equal(evalSemVoltagem.validationState.checks.imageLicense, 'unverified');
  assert.equal(evalSemVoltagem.validationState.checks.manufacturerSpecs, 'pending');
  assert.equal(evalSemVoltagem.validationState.checks.imageProductMatch, 'pending');
  assert.ok(evalSemVoltagem.validationState.pendingChecks.includes('voltage_missing'));
  assert.ok(evalSemVoltagem.validationState.pendingChecks.includes('store_status_unverified'));
  assert.ok(evalSemVoltagem.validationState.pendingChecks.includes('image_license_unverified'));

  // No dry-run, cabo de força aparece em accessoriesSeparated e rejected, sem desaparecer do relatório
  const transportRealLike = makeMockTransport({
    'Panela de Pressão Elétrica Mondial PE-38': [
      {
        itemId: '40611617242',
        shopId: '1296760327',
        productName: 'Panela de Pressão Elétrica Mondial Digital Master Cooker 5L 14 Funções 900W Preto/Inox 127V - PE-38',
        productLink: 'https://shopee.com.br/product/1296760327/40611617242',
        offerLink: 'https://s.shopee.com.br/6An3hBP16K',
        imageUrl: 'https://cf.shopee.com.br/file/sg-11134201-7rdy2-md1ri6bjh23q26',
      },
      {
        itemId: '18813399750',
        shopId: '293020938',
        productName: 'Cabo De Força Para Panela Pressão Elétrica Mondial Pratic Cook Pe-09 Pe-38 Pe-39',
        productLink: 'https://shopee.com.br/product/293020938/18813399750',
        offerLink: 'https://s.shopee.com.br/5fqn6GQv7D',
        imageUrl: 'https://cf.shopee.com.br/file/705a1f8a3cc3de322cce26337d2a3905',
      },
    ],
  });

  const dryReport = await runProductDiscoveryDryRun({
    keywords: ['Panela de Pressão Elétrica Mondial PE-38'],
    perConnectorOptions: { shopee: { env: TEST_ENV, transport: transportRealLike } },
  });

  assert.equal(dryReport.selected.length, 1);
  assert.equal(dryReport.accessoriesSeparated.length, 1);
  assert.equal(dryReport.accessoriesSeparated[0].candidate.externalIds.primaryId, '18813399750');
  assert.equal(dryReport.accessoriesSeparated[0].evaluation.decision, 'REJEITAR');
  assert.equal(dryReport.accessoriesSeparated[0].evaluation.rejectionCategory, 'ACESSORIO_FORA_DA_PAUTA');
  assert.equal(dryReport.selected[0].evaluation.validationState.readyForPublication, false);
});

console.log(`\n📊 Resultado 4B.17: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
