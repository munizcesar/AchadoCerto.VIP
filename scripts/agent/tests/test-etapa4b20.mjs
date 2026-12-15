#!/usr/bin/env node
/**
 * test-etapa4b20.mjs — Testes da Integração em Modo Sombra (Shadow Mode)
 * AchadoCerto.VIP — Etapas 4B.20 e 4B.20.1
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b20.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { createEditorialPlan } from '../content/editorial-planner.js';
import {
  SHADOW_ENGINE_VERSION,
  isShadowModeEnabled,
  resetShadowCache,
  sanitizeShadowPayload,
  buildSourcesFromKnowledge,
  findSafeOpportunityMatch,
  runEditorialShadowEvaluation,
} from '../strategy/shadow-mode.js';
import { compareShadowReports, runControlledLocalShadow } from '../strategy/run-shadow-local.mjs';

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

const SAMPLE_PRODUCT = {
  product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L',
  category: 'casa',
  subcategory: 'eletroportateis',
  brand: 'Mondial',
  active_ingredients: [],
};

const SAMPLE_KNOWLEDGE = {
  benefits: ['Timer programável', 'Válvula de segurança'],
  mechanisms: ['Controle eletrônico de pressão'],
  contraindications: [],
  sources: ['https://exemplo.com/manual'],
};

console.log('\n🧪 ETAPAS 4B.20 / 4B.20.1 — TESTES DO MODO SOMBRA HOMOLOGADO\n');

await runTest('1. Oportunidade estratégica sem equivalente não é contada como divergência real', () => {
  resetShadowCache();
  const res = runEditorialShadowEvaluation({
    canonicalProduct: { product_name: 'Cadeira Ergonômica Escritório Mesh', category: 'casa' },
    knowledge: SAMPLE_KNOWLEDGE,
    currentPlan: createEditorialPlan({ product_name: 'Cadeira Ergonômica Escritório Mesh', category: 'casa' }, SAMPLE_KNOWLEDGE),
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({
      inventorySummary: { totalArticles: 0, totalProducts: 0 },
      opportunities: [
        {
          opportunityId: 'evergreen:protetor-solar-fps',
          type: 'EVERGREEN',
          title: 'O que significam FPS e PPD no protetor solar',
          classification: 'MONITORAR',
          score: 85,
          evidenceQuality: 'PARCIAL',
          duplicityRisk: 'NONE',
          publicationReadiness: { readyForPublication: false },
          nextAction: 'Validar fontes.',
        },
      ],
    }),
  });

  const strat = res.report.comparisons.find(c => c.opportunityId === 'evergreen:protetor-solar-fps');
  assert.equal(strat.comparisonCategory, 'OPORTUNIDADE_ESTRATEGICA');
  assert.equal(res.report.metrics.totalExclusiveNewEngine, 1);
  assert.equal(res.report.metrics.totalStrategicOpportunities, 1);
});

await runTest('2. Produto com correspondência exata é associado com segurança', () => {
  const m = findSafeOpportunityMatch('Panela de Pressão Elétrica Mondial PE-38 5L', [
    {
      opportunityId: 'evergreen:casa-panela-pressao-eletrica-guia',
      title: 'Como funciona a panela de pressão elétrica e o que avaliar antes de comprar',
      topic: 'Funcionamento, segurança e critérios da panela de pressão elétrica',
    },
  ]);
  assert.equal(m.status, 'DECISAO_COMPARAVEL');
  assert.equal(m.match.opportunityId, 'evergreen:casa-panela-pressao-eletrica-guia');
});

await runTest('3. Produto da mesma categoria, mas modelo diferente -> SEM_CORRESPONDENCIA', () => {
  const m = findSafeOpportunityMatch('Panela de Pressão Elétrica Electrolux PCC20', [
    {
      opportunityId: 'evergreen:pe-38',
      title: 'Panela de Pressão Elétrica Mondial PE-38',
      topic: 'Critérios do modelo Mondial PE-38',
    },
  ]);
  assert.equal(m.status, 'SEM_CORRESPONDENCIA');
  assert.equal(m.match, null);
});

await runTest('4. Correspondência ambígua entre candidatas -> SEM_CORRESPONDENCIA', () => {
  const m = findSafeOpportunityMatch('Fritadeira Elétrica sem Óleo 4L', [
    {
      opportunityId: 'opp-a',
      title: 'Como escolher fritadeira elétrica sem óleo 4L',
      topic: 'Critérios técnicos',
    },
    {
      opportunityId: 'opp-b',
      title: 'Guia de fritadeira elétrica sem óleo 4L para cozinha',
      topic: 'Comparativo doméstico',
    },
  ]);
  assert.equal(m.status, 'SEM_CORRESPONDENCIA');
  assert.equal(m.ambiguous, true);
});

await runTest('5. Divergência real de classificação é registrada em totalRealDivergences', () => {
  resetShadowCache();
  const res = runEditorialShadowEvaluation({
    canonicalProduct: SAMPLE_PRODUCT,
    knowledge: SAMPLE_KNOWLEDGE,
    currentPlan: createEditorialPlan(SAMPLE_PRODUCT, SAMPLE_KNOWLEDGE),
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({
      inventorySummary: { totalArticles: 0, totalProducts: 0 },
      opportunities: [],
    }),
  });
  assert.equal(res.report.metrics.totalComparableDecisions, 1);
  assert.equal(res.report.metrics.totalRealDivergences, 1);
  assert.equal(res.report.comparisons[0].comparisonCategory, 'DIVERGENCIA_REAL');
});

await runTest('6. Fonte tipada preservada no fluxo (sem VERIFICADA autodeclarada)', () => {
  resetShadowCache();
  const docBytes = Buffer.from('Manual Oficial Mondial PE-38 limites 4/5 e 3/5 da cuba e segurança elétrica.', 'utf8');
  const typedKnowledge = {
    benefits: ['Segurança elétrica'],
    sources: [
      {
        type: 'official_manual',
        id: 'Manual Mondial PE-38',
        url: 'https://manuais.emondial.com/Manual-PE-38.pdf',
        documentBytes: docBytes,
        originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
        supports: 'Limites 4/5 e 3/5 da cuba e segurança elétrica da Mondial PE-38',
        verificationStatus: 'documented',
        consultedAt: '2026-12-01',
        consultationProof: {
          method: 'local_pdf_verified',
          verifiedAt: '2026-12-01',
          documentIdentity: 'Mondial PE-38',
          sha256: crypto.createHash('sha256').update(docBytes).digest('hex'),
        },
      },
    ],
  };

  const res = runEditorialShadowEvaluation({
    canonicalProduct: SAMPLE_PRODUCT,
    knowledge: typedKnowledge,
    currentPlan: createEditorialPlan(SAMPLE_PRODUCT, typedKnowledge),
    referenceDate: '2026-12-02T00:00:00Z',
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({
      inventorySummary: { totalArticles: 0, totalProducts: 0 },
      opportunities: [],
    }),
  });

  assert.equal(res.report.comparisons[0].evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(res.report.comparisons[0].newEngineClassification, 'PRODUZIR');
  assert.equal(res.report.comparisons[0].comparisonCategory, 'DECISAO_COMPARAVEL');
});

await runTest('7. URL textual não é convertida em fonte verificada', () => {
  const { sources } = buildSourcesFromKnowledge(
    SAMPLE_PRODUCT,
    { sources: ['https://manuais.emondial.com/Manual-PE-38.pdf'] },
    '2026-12-02T00:00:00Z'
  );
  assert.equal(sources[0].type, 'unverified_reference');
  assert.equal(sources[0].verificationStatus, 'unverified');
});

await runTest('8. PDF local ausente em diretório autorizado é rebaixado para ARQUIVO_LOCAL_AUSENTE', () => {
  const authorizedDir = path.join(ROOT, 'docs', 'sources');
  const { sources, provenanceNotes } = buildSourcesFromKnowledge(
    SAMPLE_PRODUCT,
    {
      sources: [
        {
          type: 'official_manual',
          id: 'Manual-PE-38.pdf',
          localPath: path.join(authorizedDir, 'nao-existe-Manual-PE-38.pdf'),
          supports: 'Limites da cuba',
          verificationStatus: 'verified',
          consultedAt: '2026-12-01',
        },
      ],
    },
    '2026-12-02T00:00:00Z',
    fs,
    { authorizedSourceRoots: [authorizedDir] }
  );
  assert.equal(sources[0].provenanceStatus, 'ARQUIVO_LOCAL_AUSENTE');
  assert.equal(sources[0].verificationStatus, 'unverified');
  assert.equal(sources[0].type, 'unverified_reference');
  assert.ok(provenanceNotes.some(n => n.includes('ausente')));
});

await runTest('9. Erro de leitura da fonte local em diretório autorizado é isolado como ERRO_LEITURA_FONTE', () => {
  const authorizedDir = path.join(ROOT, 'docs', 'sources');
  const { sources, provenanceNotes } = buildSourcesFromKnowledge(
    SAMPLE_PRODUCT,
    {
      sources: [
        {
          type: 'official_manual',
          id: 'Manual-PE-38.pdf',
          localPath: path.join(authorizedDir, 'Manual-PE-38.pdf'),
          supports: 'Limites da cuba',
          verificationStatus: 'verified',
          consultedAt: '2026-12-01',
        },
      ],
    },
    '2026-12-02T00:00:00Z',
    {
      existsSync: () => true,
      lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => true, size: 100 }),
      readFileSync: () => {
        throw new Error('EACCES permission denied');
      },
    },
    { authorizedSourceRoots: [authorizedDir] }
  );
  assert.equal(sources[0].provenanceStatus, 'ERRO_LEITURA_FONTE');
  assert.equal(sources[0].verificationStatus, 'unverified');
  assert.ok(provenanceNotes.some(n => n.includes('Erro ao ler')));
});

await runTest('10. Shadow Mode desativado por padrão e bloqueado em ambiente não controlado (CI/produção)', () => {
  const prevFlag = process.env.EDITORIAL_SHADOW_MODE;
  const prevCtx = process.env.EDITORIAL_SHADOW_CONTEXT;
  const prevCi = process.env.CI;
  try {
    delete process.env.EDITORIAL_SHADOW_MODE;
    delete process.env.EDITORIAL_SHADOW_CONTEXT;
    assert.equal(isShadowModeEnabled(), false);

    // Mesmo com EDITORIAL_SHADOW_MODE=true, sem EDITORIAL_SHADOW_CONTEXT=local_controlled não ativa
    process.env.EDITORIAL_SHADOW_MODE = 'true';
    assert.equal(isShadowModeEnabled(), false);

    // Em CI, nunca ativa mesmo com context/options
    process.env.EDITORIAL_SHADOW_CONTEXT = 'local_controlled';
    process.env.CI = 'true';
    assert.equal(isShadowModeEnabled(), false);
    assert.equal(isShadowModeEnabled({ shadowMode: true }), false);
  } finally {
    if (prevFlag === undefined) delete process.env.EDITORIAL_SHADOW_MODE;
    else process.env.EDITORIAL_SHADOW_MODE = prevFlag;
    if (prevCtx === undefined) delete process.env.EDITORIAL_SHADOW_CONTEXT;
    else process.env.EDITORIAL_SHADOW_CONTEXT = prevCtx;
    if (prevCi === undefined) delete process.env.CI;
    else process.env.CI = prevCi;
  }
});

await runTest('11. Shadow Mode ativado explicitamente em ambiente controlado', () => {
  const prevFlag = process.env.EDITORIAL_SHADOW_MODE;
  const prevCtx = process.env.EDITORIAL_SHADOW_CONTEXT;
  const prevCi = process.env.CI;
  const prevGha = process.env.GITHUB_ACTIONS;
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    delete process.env.CI;
    delete process.env.GITHUB_ACTIONS;
    process.env.NODE_ENV = 'development';
    process.env.EDITORIAL_SHADOW_MODE = 'true';
    process.env.EDITORIAL_SHADOW_CONTEXT = 'local_controlled';
    assert.equal(isShadowModeEnabled(), true);
  } finally {
    if (prevFlag === undefined) delete process.env.EDITORIAL_SHADOW_MODE;
    else process.env.EDITORIAL_SHADOW_MODE = prevFlag;
    if (prevCtx === undefined) delete process.env.EDITORIAL_SHADOW_CONTEXT;
    else process.env.EDITORIAL_SHADOW_CONTEXT = prevCtx;
    if (prevCi === undefined) delete process.env.CI;
    else process.env.CI = prevCi;
    if (prevGha === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = prevGha;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
});

await runTest('12. Erro no motor sombra não impacta o planejador principal', () => {
  const baseline = createEditorialPlan(SAMPLE_PRODUCT, SAMPLE_KNOWLEDGE);
  const plan = createEditorialPlan(SAMPLE_PRODUCT, SAMPLE_KNOWLEDGE, {
    shadowMode: true,
    shadowRunner: () => {
      throw new Error('Falha crítica simulada no Shadow Mode');
    },
  });
  assert.deepEqual(plan, baseline);
});

await runTest('13. Relatório sanitizado não contém preços, comissões, tokens ou credenciais', () => {
  const dirty = {
    opportunityId: 'test',
    price: 299.9,
    commissionRate: 0.15,
    api_key: 'sk-1234',
    nested: { token: 'abc', secret: 'xyz', ok: true },
  };
  const clean = sanitizeShadowPayload(dirty);
  assert.equal('price' in clean, false);
  assert.equal('commissionRate' in clean, false);
  assert.equal('api_key' in clean, false);
  assert.equal('token' in clean.nested, false);
  assert.equal('secret' in clean.nested, false);
  assert.equal(clean.nested.ok, true);
});

await runTest('14. Reexecução reproduzível sobre inventário real e comparação entre execuções', () => {
  const run1 = runControlledLocalShadow({
    referenceDate: '2026-12-02T00:00:00Z',
    persistReport: false,
  });
  const run2 = runControlledLocalShadow({
    referenceDate: '2026-12-02T00:00:00Z',
    persistReport: true,
  });

  assert.equal(run1.shadowResult.executed, true);
  assert.equal(run2.shadowResult.executed, true);
  assert.equal(run1.shadowResult.report.engineVersion, SHADOW_ENGINE_VERSION);
  assert.equal(run1.shadowResult.report.inventorySummary.totalArticles, 175);
  assert.deepEqual(run1.shadowResult.report.comparisons, run2.shadowResult.report.comparisons);

  const delta = compareShadowReports(run1.shadowResult.report, run2.shadowResult.report);
  assert.equal(delta.comparable, true);
  assert.equal(delta.deltas.totalEvaluated, 0);
  assert.equal(delta.deltas.totalRealDivergences, 0);
  assert.ok(run2.shadowResult.persistedPath && fs.existsSync(run2.shadowResult.persistedPath));
  assert.ok(run2.shadowResult.historyPath && fs.existsSync(run2.shadowResult.historyPath));
});

console.log(`\n📊 Resultado 4B.20.1: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
