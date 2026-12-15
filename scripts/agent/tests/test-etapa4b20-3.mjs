#!/usr/bin/env node
/**
 * test-etapa4b20-3.mjs — Auditoria Adversarial de Autenticidade e Proveniência
 * AchadoCerto.VIP — Etapa 4B.20.3
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b20-3.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';

import { evaluateTypedSources, scoreEditorialOpportunity } from '../strategy/opportunity-scorer.js';
import { resetShadowCache, runEditorialShadowEvaluation } from '../strategy/shadow-mode.js';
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
const sha256 = (text) => crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

console.log('\n🧪 ETAPA 4B.20.3 — TESTES ADVERSARIAIS DE AUTENTICIDADE E PROVENIÊNCIA\n');

await runTest('1. consultationProof fabricado manualmente (sem bytes/hash reais) NÃO vira VERIFICADA', () => {
  const res = scoreEditorialOpportunity({
    id: 'fab-proof',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'manual_inspection',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
      },
    }],
  }, { referenceDate: REF });

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.classification, 'MONITORAR');
  assert.ok(res.dimensions.sourceQuality.score <= 8);
});

await runTest('2. verifiedAt informado sem operação de consulta / bytes NÃO vira VERIFICADA', () => {
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
      },
    }],
  }, REF);

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.validationLevels.authenticity, false);
});

await runTest('3. localVerified: true sem documento local NÃO é aceito como prova', () => {
  const res = scoreEditorialOpportunity({
    id: 'local-bool-only',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      issuer: 'Mondial',
      localVerified: true,
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
    }],
  }, { referenceDate: REF });

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.classification, 'MONITORAR');
});

await runTest('4. documentIdentity incompatível com o conteúdo real -> IDENTIDADE_INCOMPATIVEL e score 0', () => {
  const realText = 'Manual do Liquidificador Turbo Power 500W com copo acrílico.';
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(realText, 'utf8'),
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial Master Cooker PE-38',
        sha256: sha256(realText),
      },
    }],
  }, REF);

  assert.equal(res.evidenceQuality, 'INTEGRIDADE_INVALIDA');
  assert.equal(res.sourceDetails[0].status, 'IDENTIDADE_INCOMPATIVEL');
  assert.equal(res.sourceScore, 0);
});

await runTest('5. SHA-256 incorreto -> INTEGRIDADE_HASH_INVALIDA e score 0', () => {
  const doc = 'Manual Oficial Mondial Master Cooker PE-38 5L 900W.';
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(doc, 'utf8'),
      originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: 'a'.repeat(64),
      },
    }],
  }, REF);

  assert.equal(res.evidenceQuality, 'INTEGRIDADE_INVALIDA');
  assert.equal(res.sourceDetails[0].status, 'INTEGRIDADE_HASH_INVALIDA');
  assert.equal(res.sourceScore, 0);
});

await runTest('6. SHA-256 correspondente ao documento correto + identidade compatível -> DOCUMENTAL_DISPONIVEL e PRODUZIR (authenticity=false)', () => {
  const doc = 'Manual Oficial Mondial Master Cooker PE-38 5L 900W válvula de controle e trava de tampa.';
  const res = scoreEditorialOpportunity({
    id: 'valid-sha',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    keywords: ['panela', 'mondial', 'pe-38'],
    readerNeed: 'Avaliar segurança e potência',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(doc, 'utf8'),
      originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
      supports: 'Capacidade 5L, potência 900W, válvula de controle e trava de tampa da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(doc),
      },
    }],
  }, { referenceDate: REF });

  assert.equal(res.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(res.classification, 'PRODUZIR');
  assert.equal(res.dimensions.sourceQuality.score, 12);
  assert.equal(res.validationLevels.authenticity, false);
});

await runTest('7. Documento alterado depois da verificação -> falha de integridade SHA-256 (0 pts)', () => {
  const originalDoc = 'Manual Oficial Mondial PE-38 5L 900W versão 1.';
  const alteredDoc = 'Manual Oficial Mondial PE-38 5L 1200W alterado.';
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(alteredDoc, 'utf8'),
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(originalDoc),
      },
    }],
  }, REF);

  assert.equal(res.evidenceQuality, 'INTEGRIDADE_INVALIDA');
  assert.equal(res.sourceScore, 0);
});

await runTest('8. URL oficial acessível sem leitura do conteúdo NÃO vira VERIFICADA', () => {
  const res = scoreEditorialOpportunity({
    id: 'url-only',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      url: 'https://manuais.emondial.com/Manual-PE-38.pdf',
      documentAccessible: true,
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
    }],
  }, { referenceDate: REF });

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.classification, 'MONITORAR');
});

await runTest('9. PDF legítimo referente a outro modelo (PE-10 para PE-38) -> MODELO_DIFERENTE (0 pts)', () => {
  const docPe10 = 'Manual Oficial Mondial PE-10 4L 800W.';
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-10',
      documentBytes: Buffer.from(docPe10, 'utf8'),
      supports: 'Capacidade 4L e potência 800W do modelo PE-10',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-10',
        sha256: sha256(docPe10),
      },
    }],
  }, REF);

  assert.equal(res.sourceDetails[0].status, 'MODELO_DIFERENTE');
  assert.equal(res.sourceScore, 0);
});

await runTest('10. Documento correto mas sem suporte à afirmação -> cobertura incompleta (MONITORAR)', () => {
  const doc = 'Manual Oficial Mondial PE-38 painel digital 14 funções e função aquecer.';
  const res = scoreEditorialOpportunity({
    id: 'missing-claim-support',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    claims: [
      { id: 'c1', text: 'Limites internos 4/5 e 3/5 da cuba', requiresProof: true },
    ],
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(doc, 'utf8'),
      originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
      supports: 'Painel digital com 14 funções e função aquecer da Mondial PE-38',
      coversClaims: ['c1'],
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(doc),
      },
    }],
  }, { referenceDate: REF });

  assert.equal(res.classification, 'MONITORAR');
  assert.equal(res.evidenceQuality, 'PARCIAL');
});

await runTest('11. Fonte correta com metadados incompletos (sem data de consulta) não vira VERIFICADA', () => {
  const doc = 'Norma ABNT NBR 14136 plugues e tomadas 10A 20A.';
  const res = evaluateTypedSources({
    title: 'Guia de tomadas NBR 14136',
    sources: [{
      type: 'regulatory_body',
      id: 'ABNT NBR 14136',
      issuer: 'ABNT',
      normId: 'NBR 14136',
      documentBytes: Buffer.from(doc, 'utf8'),
      supports: 'Padronização de tomadas 10A e 20A conforme NBR 14136',
      verificationStatus: 'documented',
    }],
  }, REF);

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.validationLevels.identification, true);
  assert.equal(res.validationLevels.authenticity, false);
});

await runTest('12. Tentativa de elevar status apenas alterando verificationStatus é bloqueada', () => {
  const res = evaluateTypedSources({
    title: 'Guia de umidificadores',
    sources: [{
      type: 'official_manual',
      id: 'Manual Umidificador',
      supports: 'Capacidade do reservatório e autonomia de umidificador',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
    }],
  }, REF);

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.ok(res.sourceScore <= 8);
});

await runTest('13. Tentativa de elevar score via stillValid: true sem proveniência é penalizada', () => {
  const res = evaluateTypedSources({
    title: 'Guia de tomadas NBR 14136',
    sources: [{
      type: 'regulatory_body',
      id: 'ABNT NBR 14136',
      supports: 'Corrente nominal de 10A e 20A na NBR 14136',
      verificationStatus: 'documented',
      stillValid: true,
    }],
  }, REF);

  assert.equal(res.sourceDetails[0].freshness, 'VALIDADE_NAO_CONFIRMADA');
  assert.ok(res.sourceScore <= 8);
});

await runTest('14. Fonte válida com data de consulta futura -> DATA_FUTURA_INVALIDA (0 pts)', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W.';
  const res = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(doc, 'utf8'),
      originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2030-05-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2030-05-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(doc),
      },
    }],
  }, REF);

  assert.equal(res.sourceDetails[0].status, 'DATA_FUTURA_INVALIDA');
  assert.equal(res.sourceScore, 0);
});

await runTest('15. Preservação da integridade após conversão pelo Shadow Mode (hash válido vs hash adulterado)', () => {
  const doc = 'Manual Oficial Mondial Master Cooker PE-38 5L 900W.';
  const product = { product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L', category: 'casa' };

  const validKnowledge = {
    benefits: ['Segurança elétrica'],
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(doc, 'utf8'),
      originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(doc),
      },
    }],
  };

  resetShadowCache();
  const okShadow = runEditorialShadowEvaluation({
    canonicalProduct: product,
    knowledge: validKnowledge,
    currentPlan: createEditorialPlan(product, validKnowledge),
    referenceDate: REF,
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({ inventorySummary: { totalArticles: 0, totalProducts: 0 }, opportunities: [] }),
  });
  assert.equal(okShadow.report.comparisons[0].evidenceQuality, 'DOCUMENTAL_DISPONIVEL');

  const tamperedKnowledge = {
    ...validKnowledge,
    sources: [{
      ...validKnowledge.sources[0],
      documentBytes: Buffer.from('Documento adulterado após verificação', 'utf8'),
    }],
  };
  resetShadowCache();
  const badShadow = runEditorialShadowEvaluation({
    canonicalProduct: product,
    knowledge: tamperedKnowledge,
    currentPlan: createEditorialPlan(product, tamperedKnowledge),
    referenceDate: REF,
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({ inventorySummary: { totalArticles: 0, totalProducts: 0 }, opportunities: [] }),
  });
  assert.equal(badShadow.report.comparisons[0].evidenceQuality, 'INTEGRIDADE_INVALIDA');
  assert.equal(badShadow.report.comparisons[0].newEngineClassification, 'REJEITAR');
});

console.log(`\n📊 Resultado 4B.20.3: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
