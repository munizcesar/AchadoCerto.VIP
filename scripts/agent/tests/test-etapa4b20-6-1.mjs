#!/usr/bin/env node
/**
 * test-etapa4b20-6-1.mjs — Homologação de Regressões e Compatibilidade dos Consumidores
 * AchadoCerto.VIP — Etapa 4B.20.6.1
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b20-6-1.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';

import {
  evaluateTypedSources,
  scoreEditorialOpportunity,
} from '../strategy/opportunity-scorer.js';
import { runEditorialStrategyDryRun } from '../strategy/editorial-dry-run.js';
import {
  resetShadowCache,
  runEditorialShadowEvaluation,
  sanitizeShadowPayload,
} from '../strategy/shadow-mode.js';
import { createEditorialPlan } from '../content/editorial-planner.js';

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
const sha256 = (buf) => crypto.createHash('sha256').update(Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8')).digest('hex');

console.log('\n🧪 ETAPA 4B.20.6.1 — COMPATIBILIDADE DOS CONSUMIDORES E HOMOLOGAÇÃO\n');

await runTest('1. Classificações PRODUZIR, MONITORAR, ATUALIZAR, REVISAR e REJEITAR preservadas sem autenticidade falsa', () => {
  const doc = 'Manual Oficial Mondial Master Cooker PE-38 5L 900W trava de segurança.';
  const docSource = {
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    url: 'https://manuais.emondial.com/pe38.pdf',
    documentBytes: Buffer.from(doc, 'utf8'),
    supports: 'Capacidade 5L, potência 900W e trava de segurança da Mondial PE-38',
    verificationStatus: 'documented',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'local_file',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  };

  const base = {
    id: 'compat-1',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    topic: 'Segurança e potência da Mondial PE-38',
    pillar: 'casa',
    keywords: ['panela', 'mondial', 'pe-38'],
    readerNeed: 'Avaliar segurança e potência da panela elétrica',
  };

  // PRODUZIR via DOCUMENTAL_DISPONIVEL (authenticity permanece false)
  const produzir = scoreEditorialOpportunity({ ...base, sources: [docSource] }, { referenceDate: REF });
  assert.equal(produzir.classification, 'PRODUZIR');
  assert.equal(produzir.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(produzir.validationLevels.authenticity, false);

  // MONITORAR quando falta comprovação ou tenta verified sem prova independente
  const monitorar = scoreEditorialOpportunity(
    { ...base, sources: [{ ...docSource, verificationStatus: 'verified' }] },
    { referenceDate: REF }
  );
  assert.equal(monitorar.classification, 'MONITORAR');
  assert.equal(monitorar.evidenceQuality, 'PARCIAL');
  assert.equal(monitorar.validationLevels.authenticity, false);

  // ATUALIZAR quando há updateCandidate
  const atualizar = scoreEditorialOpportunity({
    ...base,
    sources: [docSource],
    inventoryOverlap: {
      duplicityRisk: 'MEDIUM',
      duplicationType: 'ATUALIZACAO_NECESSARIA',
      exactOrNearDuplicate: false,
      relatedArticles: [{ slug: 'guia-pe-38', url: '/blog/guia-pe-38' }],
      updateCandidate: { slug: 'guia-pe-38', url: '/blog/guia-pe-38' },
    },
  }, { referenceDate: REF });
  assert.equal(atualizar.classification, 'ATUALIZAR');

  // REVISAR quando recommendedFormat === 'revisao_evergreen'
  const revisar = scoreEditorialOpportunity({
    ...base,
    recommendedFormat: 'revisao_evergreen',
    sources: [docSource],
    inventoryOverlap: {
      duplicityRisk: 'LOW',
      duplicationType: 'REVISAO_LEGADO',
      exactOrNearDuplicate: false,
      relatedArticles: [{ slug: 'guia-pe-38', url: '/blog/guia-pe-38' }],
    },
  }, { referenceDate: REF });
  assert.equal(revisar.classification, 'REVISAR');

  // REJEITAR quando há duplicidade exata ou integridade inválida
  const rejeitar = scoreEditorialOpportunity({
    ...base,
    sources: [{ ...docSource, consultationProof: { ...docSource.consultationProof, sha256: '0'.repeat(64) } }],
  }, { referenceDate: REF });
  assert.equal(rejeitar.classification, 'REJEITAR');
  assert.equal(rejeitar.evidenceQuality, 'INTEGRIDADE_INVALIDA');
});

await runTest('2. editorial-dry-run.js não promove nenhuma oportunidade para VERIFICADA nem authenticity=true', () => {
  const dryRun = runEditorialStrategyDryRun({
    referenceDate: REF,
    inventory: { totalArticles: 0, totalProducts: 0, articles: [], products: [], categoryCounts: {} },
  });

  assert.equal(dryRun.mode, 'dry-run');
  assert.ok(dryRun.summary.totalEvaluated > 0);
  const allOps = [
    ...dryRun.byClassification.PRODUZIR,
    ...dryRun.byClassification.MONITORAR,
    ...dryRun.byClassification.ATUALIZAR,
    ...dryRun.byClassification.REVISAR,
    ...dryRun.byClassification.REJEITAR,
  ];
  for (const op of allOps) {
    assert.notEqual(op.evidenceQuality, 'VERIFICADA');
    if (op.validationLevels) {
      assert.equal(op.validationLevels.authenticity, false);
    }
  }
});

await runTest('3. shadow-mode.js preserva DOCUMENTAL_DISPONIVEL/PARCIAL sem interpretar como autenticidade e sanitiza payload', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W trava de segurança.';
  const product = { product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L', category: 'casa' };
  const kb = {
    benefits: ['Segurança'],
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      url: 'https://manuais.emondial.com/pe38.pdf',
      documentBytes: Buffer.from(doc, 'utf8'),
      originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
      supports: 'Capacidade 5L, potência 900W e trava de segurança da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_file',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(doc),
      },
    }],
  };

  resetShadowCache();
  const shadow = runEditorialShadowEvaluation({
    canonicalProduct: product,
    knowledge: kb,
    currentPlan: createEditorialPlan(product, kb),
    referenceDate: REF,
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({ inventorySummary: { totalArticles: 0, totalProducts: 0 }, opportunities: [] }),
  });

  assert.equal(shadow.executed, true);
  assert.equal(shadow.report.comparisons[0].evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  const sanitized = sanitizeShadowPayload(shadow.report);
  assert.equal(JSON.stringify(sanitized).includes('documentBytes'), false);
});

await runTest('4. editorial-planner.js integra Shadow Mode sem efeitos colaterais e isola falhas', () => {
  const product = { product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L', category: 'casa' };
  const kb = { benefits: ['Segurança'] };
  let shadowCaptured = null;

  const plan = createEditorialPlan(product, kb, {
    shadowMode: true,
    onShadowResult: (r) => { shadowCaptured = r; },
    shadowRunner: () => { throw new Error('Falha simulada no shadow'); },
  });

  assert.ok(plan);
  assert.ok(typeof plan.primary_keyword === 'string' && plan.primary_keyword.length > 0);
  assert.equal(shadowCaptured, null);

  const evalOnly = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual PE-38',
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
    }],
  }, REF);
  assert.equal(evalOnly.validationLevels.authenticity, false);
});

console.log(`\n📊 Resultado 4B.20.6.1: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
