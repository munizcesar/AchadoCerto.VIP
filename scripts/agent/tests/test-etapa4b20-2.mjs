#!/usr/bin/env node
/**
 * test-etapa4b20-2.mjs — Testes de Proveniência e Validação Efetiva de Fontes
 * AchadoCerto.VIP — Etapa 4B.20.2
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b20-2.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

import { evaluateTypedSources, scoreEditorialOpportunity } from '../strategy/opportunity-scorer.js';
import { generateEvergreenOpportunities } from '../strategy/evergreen-engine.js';
import { buildSourcesFromKnowledge, runEditorialShadowEvaluation, resetShadowCache } from '../strategy/shadow-mode.js';
import { createEditorialPlan } from '../content/editorial-planner.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..', '..');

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

const REF = new Date('2026-12-02T00:00:00Z');

console.log('\n🧪 ETAPA 4B.20.2 — TESTES DE PROVENIÊNCIA E VALIDAÇÃO DE FONTES\n');

await runTest('1. URL cadastrada sem consulta efetiva não vira VERIFICADA', () => {
  const res = scoreEditorialOpportunity({
    id: 'url-sem-consulta',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    keywords: ['panela', 'mondial', 'pe-38'],
    readerNeed: 'Entender segurança do modelo PE-38',
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-38',
        url: 'https://manuais.emondial.com/Manual-PE-38.pdf',
        supports: 'Capacidade 5L, potência 900W e válvula da Mondial PE-38',
        verificationStatus: 'documented',
      },
    ],
  }, { referenceDate: REF });

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.classification, 'MONITORAR');
});

await runTest('2. PDF acessível e identificado com consulta efetiva -> DOCUMENTAL_DISPONIVEL / PRODUZIR (sem VERIFICADA autodeclarada)', () => {
  const docBytes = Buffer.from('Manual Oficial Mondial Master Cooker PE-38/PE-39/PE-40/PE-41 5L 900W trava de segurança.', 'utf8');
  const docHash = crypto.createHash('sha256').update(docBytes).digest('hex');
  const res = scoreEditorialOpportunity({
    id: 'pdf-verificado',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    keywords: ['panela', 'mondial', 'pe-38'],
    readerNeed: 'Entender segurança do modelo PE-38',
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-38',
        url: 'https://manuais.emondial.com/Manual-PE-38.pdf',
        issuer: 'Mondial',
        documentModel: 'PE-38',
        documentBytes: docBytes,
        originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
        supports: 'Capacidade 5L, potência 900W e trava de segurança da Mondial PE-38',
        verificationStatus: 'documented',
        consultedAt: '2026-12-01',
        consultationProof: {
          method: 'local_pdf_verified',
          verifiedAt: '2026-12-01',
          documentIdentity: 'Mondial Master Cooker PE-38',
          documentAccessible: true,
          sha256: docHash,
        },
      },
    ],
  }, { referenceDate: REF });

  assert.equal(res.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(res.classification, 'PRODUZIR');
  assert.equal(res.validationLevels.authenticity, false);
});

await runTest('3. PDF indisponível -> FONTE_INDISPONIVEL e score 0', () => {
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [
      {
        type: 'official_manual',
        id: 'Manual-PE-38.pdf',
        documentAccessible: false,
        provenanceStatus: 'ARQUIVO_LOCAL_AUSENTE',
        supports: 'Limites 4/5 e 3/5 da cuba',
        verificationStatus: 'verified',
        consultedAt: '2026-12-01',
      },
    ],
  }, REF);

  assert.equal(res.evidenceQuality, 'FONTE_INDISPONIVEL');
  assert.equal(res.sourceScore, 0);
  assert.equal(res.sourceDetails[0].status, 'FONTE_INDISPONIVEL');
});

await runTest('4. Documento de modelo diferente -> NAO_RELACIONADA / MODELO_DIFERENTE', () => {
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-10',
        supports: 'Capacidade de 4L do modelo PE-10',
        verificationStatus: 'verified',
        consultedAt: '2026-12-01',
        consultationProof: { method: 'manual_inspection', verifiedAt: '2026-12-01', documentIdentity: 'PE-10' },
      },
    ],
  }, REF);

  assert.equal(res.evidenceQuality, 'NAO_RELACIONADA');
  assert.equal(res.sourceDetails[0].status, 'MODELO_DIFERENTE');
  assert.equal(res.sourceScore, 0);
});

await runTest('5. Documento que não sustenta a afirmação -> PARCIAL / claimCoverage incompleto', () => {
  const res = scoreEditorialOpportunity({
    id: 'nao-sustenta',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    claims: [
      { id: 'c1', text: 'Potência nominal de 900W da PE-38', requiresProof: true },
      { id: 'c2', text: 'Limites 4/5 e 3/5 da cuba da PE-38', requiresProof: true },
    ],
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-38',
        supports: 'Especificação de potência nominal de 900W da Mondial PE-38',
        coversClaims: ['c1', 'c2'],
        verificationStatus: 'verified',
        consultedAt: '2026-12-01',
        consultationProof: { method: 'manual_inspection', verifiedAt: '2026-12-01', documentIdentity: 'PE-38' },
      },
    ],
  }, { referenceDate: REF });

  assert.equal(res.classification, 'MONITORAR');
  assert.equal(res.evidenceQuality, 'PARCIAL');
});

await runTest('6. Fonte com data de consulta futura -> DATA_FUTURA_INVALIDA e score 0', () => {
  const res = evaluateTypedSources({
    title: 'Guia de tomadas NBR 14136',
    sources: [
      {
        type: 'regulatory_body',
        id: 'ABNT NBR 14136',
        supports: 'Corrente nominal de 10A e 20A na NBR 14136',
        verificationStatus: 'verified',
        consultedAt: '2030-01-01',
        consultationProof: { method: 'manual_inspection', verifiedAt: '2030-01-01', normId: 'NBR 14136' },
      },
    ],
  }, REF);

  assert.equal(res.sourceDetails[0].status, 'DATA_FUTURA_INVALIDA');
  assert.equal(res.sourceScore, 0);
});

await runTest('7. Fonte com metadados incompletos não atinge VERIFICADA', () => {
  const res = evaluateTypedSources({
    title: 'Guia de tomadas NBR 14136',
    sources: [
      {
        type: 'regulatory_body',
        id: 'NBR 14136',
        supports: 'Tomadas 10A e 20A',
        verificationStatus: 'documented',
      },
    ],
  }, REF);

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.evidenceQuality, 'PARCIAL');
});

await runTest('8. Fontes com evidências complementares cobrem 100% das afirmações com comprovação', () => {
  const doc1 = Buffer.from('Tabela Inmetro Procel A eficiência energética Ar-condicionado Inverter 12000 BTUs.', 'utf8');
  const doc2 = Buffer.from('Ficha Técnica Fabricante Ar-condicionado Inverter 12000 BTUs: nível de ruído em decibéis.', 'utf8');
  const res = evaluateTypedSources({
    title: 'Ar-condicionado Inverter 12000 BTUs',
    claims: [
      { id: 'c1', text: 'Selo Procel A de eficiência energética', requiresProof: true },
      { id: 'c2', text: 'Nível de ruído em decibéis', requiresProof: true },
    ],
    sources: [
      {
        type: 'regulatory_body',
        id: 'Tabela Inmetro Inverter 12000 BTUs',
        documentBytes: doc1,
        originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'inmetro.gov.br' },
        supports: 'Eficiência energética selo Procel A para ar-condicionado inverter 12000 BTUs',
        coversClaims: ['c1'],
        verificationStatus: 'documented',
        consultedAt: '2026-11-20',
        consultationProof: {
          method: 'official_doc_fetched',
          verifiedAt: '2026-11-20',
          issuer: 'Inmetro',
          documentIdentity: 'Tabela Inmetro Inverter 12000 BTUs',
          sha256: crypto.createHash('sha256').update(doc1).digest('hex'),
        },
      },
      {
        type: 'manufacturer_documentation',
        id: 'Ficha Técnica Inverter 12000 BTUs',
        documentBytes: doc2,
        originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'fabricante.com' },
        supports: 'Nível de ruído em decibéis do ar-condicionado inverter 12000 BTUs',
        coversClaims: ['c2'],
        verificationStatus: 'documented',
        consultedAt: '2026-11-20',
        consultationProof: {
          method: 'official_doc_fetched',
          verifiedAt: '2026-11-20',
          issuer: 'Fabricante',
          documentIdentity: 'Ficha Técnica Inverter 12000 BTUs',
          sha256: crypto.createHash('sha256').update(doc2).digest('hex'),
        },
      },
    ],
  }, REF);

  assert.equal(res.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(res.validationLevels.authenticity, false);
  assert.deepEqual(res.claimCoverage, { required: 2, covered: 2, complete: true });
});

await runTest('9. Fonte cuja validade depende de atualização (antiga ou stillValid sem proveniência) -> MONITORAR', () => {
  const res = scoreEditorialOpportunity({
    id: 'antiga',
    type: 'EVERGREEN',
    title: 'Guia de tomadas NBR 14136',
    pillar: 'dicas',
    sources: [
      {
        type: 'regulatory_body',
        id: 'ABNT NBR 14136',
        supports: 'Padrão de tomadas NBR 14136',
        verificationStatus: 'documented',
        consultedAt: '2020-01-01',
        stillValid: true,
      },
    ],
  }, { referenceDate: REF });

  assert.equal(res.classification, 'MONITORAR');
  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
});

await runTest('10. Fonte declarada como verified sem comprovação efetiva é rebaixada para REFERENCIA_NAO_VERIFICADA', () => {
  const res = scoreEditorialOpportunity({
    id: 'fake-verified',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-38',
        url: 'https://manuais.emondial.com/Manual-PE-38.pdf',
        supports: 'Limites da cuba e segurança da Mondial PE-38',
        verificationStatus: 'verified',
        consultedAt: '2026-12-02',
      },
    ],
  }, { referenceDate: REF });

  assert.equal(res.classification, 'MONITORAR');
  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.ok(res.sourceDetails.some(d => d.status === 'REFERENCIA_NAO_VERIFICADA'));
  assert.ok(res.dimensions.sourceQuality.score <= 8);
});

await runTest('11. Preservação da proveniência entre Knowledge Builder, Evergreen Engine e Shadow Mode', () => {
  const evergreenOpps = generateEvergreenOpportunities({ inventory: { articles: [] }, includeInventoryRefresh: false });
  const pe38 = evergreenOpps.find(o => o.id === 'evergreen:casa-panela-pressao-eletrica-guia');
  assert.ok(pe38);
  assert.notEqual(pe38.sources[0].verificationStatus, 'verified');

  const docBytes = Buffer.from('Manual Oficial Mondial PE-38 900W 5L.', 'utf8');
  const docHash = crypto.createHash('sha256').update(docBytes).digest('hex');

  const kbTyped = {
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-38',
        url: 'https://manuais.emondial.com/Manual-PE-38.pdf',
        issuer: 'Mondial',
        documentModel: 'PE-38',
        documentBytes: docBytes,
        originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
        supports: 'Potência 900W e capacidade 5L da Mondial PE-38',
        verificationStatus: 'documented',
        consultedAt: '2026-12-01',
        consultationProof: {
          method: 'local_pdf_verified',
          verifiedAt: '2026-12-01',
          documentIdentity: 'Mondial PE-38',
          sha256: docHash,
        },
      },
    ],
  };

  const { sources } = buildSourcesFromKnowledge({ product_name: 'Panela PE-38' }, kbTyped, REF);
  assert.equal(sources[0].consultationProof.method, 'local_pdf_verified');
  assert.equal(sources[0].documentModel, 'PE-38');

  resetShadowCache();
  const shadow = runEditorialShadowEvaluation({
    canonicalProduct: { product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L', category: 'casa' },
    knowledge: kbTyped,
    currentPlan: createEditorialPlan({ product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L', category: 'casa' }, kbTyped),
    referenceDate: REF,
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({ inventorySummary: { totalArticles: 0, totalProducts: 0 }, opportunities: [] }),
  });
  assert.equal(shadow.report.comparisons[0].evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
});

await runTest('12. Ausência de elevação artificial de score (URL acessível isolada não vira VERIFICADA)', () => {
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-38',
        url: 'https://manuais.emondial.com/Manual-PE-38.pdf',
        documentAccessible: true,
        supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
        verificationStatus: 'verified',
        consultedAt: '2026-12-02',
      },
    ],
  }, REF);

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.ok(res.sourceScore <= 8);
});

console.log(`\n📊 Resultado 4B.20.2: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
