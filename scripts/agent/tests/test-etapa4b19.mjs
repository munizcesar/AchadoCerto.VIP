#!/usr/bin/env node
/**
 * test-etapa4b19.mjs — Testes Offline do Motor Editorial Evergreen + Sazonal Recalibrado
 * AchadoCerto.VIP — Etapa 4B.19.2
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b19.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  extractProductIdentity,
  normalizeEditorialToken,
  tokenizeEditorialText,
  assessExistingArticleQuality,
  analyzeInventoryOverlap,
} from '../strategy/inventory-analyzer.js';
import {
  computeEasterSunday,
  loadSeasonalCalendar,
  resolveSeasonalWindow,
  generateSeasonalOpportunities,
} from '../strategy/seasonal-calendar.js';
import { generateEvergreenOpportunities } from '../strategy/evergreen-engine.js';
import {
  evaluateTypedSources,
  scoreEditorialOpportunity,
} from '../strategy/opportunity-scorer.js';
import { runEditorialStrategyDryRun } from '../strategy/editorial-dry-run.js';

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
    console.log(`  ❌ ${name} — ${err.message}`);
  }
}

function makeFixtureInventory(items = []) {
  return {
    loadedAt: '2026-12-02T23:00:00Z',
    totalArticles: items.length,
    totalProducts: 0,
    categoryCounts: {},
    articles: items.map(it => ({
      ...it,
      url: `/blog/${it.slug}`,
      qualityAssessment: it.qualityAssessment || assessExistingArticleQuality({
        title: it.title,
        slug: it.slug,
        description: it.description || 'Descrição editorial completa para teste unitário.',
        body: it.body || '## Seção 1\nTexto base.\n\n## Seção 2\nMais detalhes técnicos.',
        wordCount: it.wordCount ?? 600,
        h2Count: it.h2Count ?? 2,
      }),
      tokens: new Set(tokenizeEditorialText(`${it.title} ${it.description || ''} ${(it.tags || []).join(' ')}`)),
    })),
    products: [],
  };
}

console.log('\n🧪 ETAPA 4B.19.2 — TESTES DE RECALIBRAÇÃO DO MOTOR EDITORIAL');

await runTest('1 e 2. Fonte técnica documentada é DOCUMENTAL_DISPONIVEL (sem VERIFICADA autodeclarada) e fonte genérica não vira evidência', async () => {
  // 1 e 2. Fonte técnica coerente e atual sem prova independente fica em DOCUMENTAL_DISPONIVEL (documented) / PARCIAL (verified bloqueado); fonte genérica não
  const docBytes = Buffer.from('Manual PE-38 limites 4/5 e 3/5 da panela de pressão elétrica.', 'utf8');
  const documented = evaluateTypedSources(
    {
      title: 'Panela de pressão elétrica PE-38',
      topic: 'Limites internos e segurança da panela de pressão elétrica',
      sources: [{
        type: 'official_manual',
        id: 'Manual PE-38',
        documentBytes: docBytes,
        originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
        supports: 'Limites 4/5 e 3/5 da panela de pressão elétrica',
        verificationStatus: 'documented',
        consultedAt: '2026-12-02',
        consultationProof: {
          method: 'local_pdf_verified',
          verifiedAt: '2026-12-02',
          documentIdentity: 'Manual PE-38',
          sha256: crypto.createHash('sha256').update(docBytes).digest('hex'),
        },
      }],
    },
    new Date('2026-12-02T00:00:00Z')
  );
  assert.equal(documented.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(documented.sourceScore, 12);
  assert.equal(documented.validationLevels.integrity, true);
  assert.equal(documented.validationLevels.authenticity, false);

  const selfVerified = evaluateTypedSources(
    {
      title: 'Panela de pressão elétrica PE-38',
      topic: 'Limites internos e segurança da panela de pressão elétrica',
      sources: [{
        type: 'official_manual',
        id: 'Manual PE-38',
        documentBytes: docBytes,
        originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
        supports: 'Limites 4/5 e 3/5 da panela de pressão elétrica',
        verificationStatus: 'verified',
        consultedAt: '2026-12-02',
        consultationProof: {
          method: 'local_pdf_verified',
          verifiedAt: '2026-12-02',
          documentIdentity: 'Manual PE-38',
          sha256: crypto.createHash('sha256').update(docBytes).digest('hex'),
        },
      }],
    },
    new Date('2026-12-02T00:00:00Z')
  );
  assert.notEqual(selfVerified.evidenceQuality, 'VERIFICADA');
  assert.equal(selfVerified.evidenceQuality, 'PARCIAL');
  assert.equal(selfVerified.validationLevels.authenticity, false);

  const generic = evaluateTypedSources({
    sources: [{ type: 'unverified_reference', id: 'Texto genérico sem fonte', verificationStatus: 'unverified' }],
  });
  assert.equal(generic.evidenceQuality, 'REFERENCIA_NAO_VERIFICADA');
  assert.equal(generic.sourceScore, 2);
});

await runTest('3 e 4. Calendário e auditoria do inventário não pontuam como fonte técnica externa', async () => {
  const calOnly = evaluateTypedSources({
    sources: [{ type: 'calendar_entry', id: 'Black Friday', verificationStatus: 'calendar_schedule_only' }],
  });
  assert.equal(calOnly.sourceScore, 0);
  assert.equal(calOnly.evidenceQuality, 'HIPOTESE_EDITORIAL');

  const invOnly = evaluateTypedSources({
    sources: [{ type: 'inventory_audit', id: 'Auditoria local', verificationStatus: 'internal_audit' }],
  });
  assert.equal(invOnly.sourceScore, 0);
  assert.equal(invOnly.evidenceQuality, 'HIPOTESE_EDITORIAL');
});

await runTest('5. Ausência de fontes suficientes limita a classificação a MONITORAR', async () => {
  const res = scoreEditorialOpportunity({
    id: 'ev-sem-fonte',
    type: 'EVERGREEN',
    title: 'Comparativo sem fontes técnicas confirmadas',
    topic: 'Descrição clara de tema que exige comprovação documental',
    pillar: 'casa',
    keywords: ['umidificador', 'climatizador'],
    readerNeed: 'Entender diferenças funcionais entre os aparelhos',
    requiresExternalProof: true,
    sources: [{ type: 'unverified_reference', id: 'Hipótese inicial', verificationStatus: 'unverified' }],
  });
  assert.equal(res.classification, 'MONITORAR');
  assert.equal(res.evidenceQuality, 'REFERENCIA_NAO_VERIFICADA');
});

await runTest('6, 7, 8, 9 e 18. Calendário 2026-12-02: Black Friday encerrada, Natal/Verão DISTRIBUTION, Carnaval/Volta às aulas DISCOVERY', async () => {
  const cal = loadSeasonalCalendar();
  const inv = makeFixtureInventory([]);
  const opps = generateSeasonalOpportunities({
    referenceDate: '2026-12-02T00:00:00Z',
    calendar: cal,
    inventory: inv,
  });

  const bf = opps.find(o => o.eventId === 'black-friday-criterios');
  assert.ok(bf);
  assert.equal(bf.seasonalContext.phase, 'POST_EVENT');
  assert.equal(bf.seasonalContext.isPastEvent, true);
  assert.equal(scoreEditorialOpportunity(bf).classification, 'REJEITAR');

  const natal = opps.find(o => o.eventId === 'natal-ano-novo');
  assert.equal(natal.seasonalContext.phase, 'DISTRIBUTION');
  assert.equal(scoreEditorialOpportunity(natal).classification, 'MONITORAR');

  const verao = opps.find(o => o.eventId === 'verao-calor');
  assert.equal(verao.seasonalContext.phase, 'DISTRIBUTION');
  assert.equal(scoreEditorialOpportunity(verao, { referenceDate: '2026-12-02T00:00:00Z' }).classification, 'MONITORAR');

  const carnaval = opps.find(o => o.eventId === 'carnaval');
  assert.equal(carnaval.seasonalContext.phase, 'DISCOVERY');
  const carnavalScored = scoreEditorialOpportunity(carnaval);
  assert.equal(carnavalScored.classification, 'MONITORAR');
  assert.equal(carnavalScored.dimensions.calendarFit.score, 4);

  const voltaAulas = opps.find(o => o.eventId === 'volta-as-aulas');
  assert.equal(voltaAulas.seasonalContext.phase, 'DISCOVERY');
  assert.equal(scoreEditorialOpportunity(voltaAulas).classification, 'MONITORAR');

  // MONITORING nunca recebe PRODUZIR automaticamente
  const bfMonitoring = resolveSeasonalWindow(
    cal.events.find(e => e.id === 'black-friday-criterios'),
    new Date('2026-11-25T00:00:00Z'),
    cal.defaultWindows
  );
  assert.equal(bfMonitoring.phase, 'MONITORING');
  const monOpp = scoreEditorialOpportunity({
    ...bf,
    seasonalContext: { ...bf.seasonalContext, ...bfMonitoring },
    sources: [{ type: 'official_manual', id: 'Fonte técnica', verificationStatus: 'verified' }],
  });
  assert.equal(monOpp.classification, 'MONITORAR');

  // PRODUCTION com fonte técnica permite PRODUZIR
  const bfProd = resolveSeasonalWindow(
    cal.events.find(e => e.id === 'black-friday-criterios'),
    new Date('2026-10-15T00:00:00Z'),
    cal.defaultWindows
  );
  assert.equal(bfProd.phase, 'PRODUCTION');
  const prodOpp = scoreEditorialOpportunity({
    ...bf,
    seasonalContext: { ...bf.seasonalContext, ...bfProd },
    sources: [{
      type: 'regulatory_body',
      id: 'Guia Procon/Inmetro',
      supports: 'Critérios técnicos, modelo exato, voltagem e garantia antes da compra na Black Friday',
      verificationStatus: 'documented',
      consultedAt: '2026-10-10',
      stillValid: true,
      stillValidEvidence: {
        issuer: 'Procon / Inmetro',
        normId: 'Guia-BlackFriday-2026',
        verifiedAt: '2026-10-10',
        justification: 'Orientação oficial vigente para compras e verificação de selo Inmetro.',
      },
    }],
  }, { referenceDate: new Date('2026-10-15T00:00:00Z') });
  assert.equal(prodOpp.classification, 'PRODUZIR');
  assert.equal(computeEasterSunday(2027).toISOString().slice(0, 10), '2027-03-28');
});

await runTest('10, 11 e 12. Atualização: completo sem FAQ NÃO atualiza; curto incompleto e longo superficial SIM', async () => {
  const inv = makeFixtureInventory([
    {
      slug: 'artigo-completo-sem-faq',
      title: 'Guia completo de manutenção residencial',
      wordCount: 900,
      h2Count: 4,
      hasFaq: false,
    },
    {
      slug: 'artigo-curto-incompleto',
      title: 'Resumo curto incompleto',
      description: 'Curta',
      wordCount: 150,
      h2Count: 1,
      hasFaq: false,
    },
    {
      slug: 'artigo-longo-superficial',
      title: 'Texto longo e genérico',
      wordCount: 650,
      h2Count: 1,
      body: 'Produto de alta qualidade no mercado atual. Em conclusão, vale ressaltar que é excelente escolha.',
    },
  ]);

  const opps = generateEvergreenOpportunities({ inventory: inv, themeSeeds: [], includeInventoryRefresh: true });
  const slugs = opps.map(o => o.id);
  assert.equal(slugs.includes('evergreen-refresh:artigo-completo-sem-faq'), false);
  assert.equal(slugs.includes('evergreen-refresh:artigo-curto-incompleto'), true);
  assert.equal(slugs.includes('evergreen-refresh:artigo-longo-superficial'), true);
});

await runTest('13 e 14. Singular/plural normalizados e artigos complementares NÃO são rejeitados como duplicados', async () => {
  assert.equal(normalizeEditorialToken('panelas'), normalizeEditorialToken('panela'));
  assert.equal(normalizeEditorialToken('umidificadores'), normalizeEditorialToken('umidificador'));
  assert.equal(normalizeEditorialToken('refrigeradores'), normalizeEditorialToken('geladeira'));

  const inv = makeFixtureInventory([
    {
      slug: 'panela-eletrica-mondial-pe38',
      title: 'Panela de Pressão Elétrica Mondial PE-38 5L',
      description: 'Análise do modelo PE-38 900W',
      category: 'casa',
      tags: ['panela', 'cozinha'],
    },
  ]);

  const complementary = analyzeInventoryOverlap(
    {
      title: 'Como funciona a panela de pressão elétrica e critérios de segurança',
      topic: 'Funcionamento e limites de uso doméstico',
      keywords: ['panela', 'segurança', 'funcionamento', 'limites'],
      category: 'casa',
    },
    inv
  );

  assert.equal(complementary.exactOrNearDuplicate, false);
  assert.ok(['COMPLEMENTAR', 'ARTIGOS_COMPLEMENTARES', 'TEMAS_DIFERENTES'].includes(complementary.duplicationType));
});

await runTest('15, 16 e 17. Comissão bloqueada, separação potencial vs prontidão e revisão humana para saúde', async () => {
  assert.throws(
    () =>
      scoreEditorialOpportunity({
        id: 'comissao-proibida',
        type: 'EVERGREEN',
        title: 'Teste',
        topic: 'Teste',
        pillar: 'casa',
        commissionRate: 0.1,
      }),
    /comissão/i
  );

  const saude = scoreEditorialOpportunity({
    id: 'saude-rotulo',
    type: 'EVERGREEN',
    title: 'Como ler tabela nutricional de suplementos',
    topic: 'Critérios regulatórios para interpretar rótulos nutricionais',
    pillar: 'saude',
    keywords: ['tabela nutricional', 'suplementos'],
    readerNeed: 'Compreender concentração por porção e rotulagem',
    sources: [{
      type: 'regulatory_body',
      id: 'Anvisa RDC 243/2018',
      supports: 'Regras oficiais de rotulagem nutricional e concentração de suplementos alimentares',
      verificationStatus: 'documented',
      consultedAt: '2026-10-10',
      stillValid: true,
      stillValidEvidence: {
        issuer: 'Anvisa',
        normId: 'RDC 243/2018',
        verifiedAt: '2026-10-10',
        justification: 'Resolução da Diretoria Colegiada vigente para suplementos alimentares.',
      },
    }],
    requiresHumanReview: true,
  });

  assert.equal(saude.classification, 'PRODUZIR');
  assert.equal(saude.publicationReadiness.readyForPublication, false);
  assert.equal(saude.publicationReadiness.requiresHumanReview, true);
  assert.ok(saude.publicationReadiness.blockers.includes('revisao_humana_obrigatoria_saude_seguranca'));
});

await runTest('Dry-run real em 2026-12-02 preserva 175 artigos sem efeitos colaterais', async () => {
  const realDry = runEditorialStrategyDryRun({
    referenceDate: '2026-12-02T00:00:00Z',
    blogDir: path.join(ROOT, 'src', 'content', 'blog'),
    productsDir: path.join(ROOT, 'src', 'content', 'products'),
  });
  assert.equal(realDry.inventorySummary.totalArticles, 175);
  assert.equal(realDry.sideEffects.articlesModified, false);
  assert.equal(realDry.sideEffects.articlesPublished, false);
});

await runTest('19 (4B.19.4). Coerência temática, supports vazio, fonte antiga e cobertura parcial', async () => {
  const ref = new Date('2026-12-02T00:00:00Z');

  // Manual de liquidificador em pauta de air fryer -> NAO_RELACIONADA / REJEITAR
  const mismatch = scoreEditorialOpportunity({
    id: 'air-fryer-test',
    type: 'EVERGREEN',
    title: 'Como escolher Air Fryer segura para cozinha',
    topic: 'Critérios técnicos de fritadeira elétrica sem óleo',
    pillar: 'casa',
    keywords: ['air fryer', 'fritadeira'],
    readerNeed: 'Avaliar capacidade e potência de fritadeira elétrica',
    sources: [{
      type: 'official_manual',
      id: 'Manual de Liquidificador XPTO',
      supports: 'Potência e lâminas do liquidificador XPTO',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
    }],
  }, { referenceDate: ref });
  assert.equal(mismatch.evidenceQuality, 'NAO_RELACIONADA');
  assert.equal(mismatch.classification, 'REJEITAR');

  // supports vazio -> INSUFICIENTE (0 pts)
  const emptySupports = evaluateTypedSources({
    title: 'Air Fryer X',
    sources: [{ type: 'official_manual', id: 'Manual Air Fryer', supports: '', verificationStatus: 'verified' }],
  }, ref);
  assert.equal(emptySupports.sourceScore, 0);
  assert.equal(emptySupports.evidenceQuality, 'INSUFICIENTE');

  // Fonte antiga (2018) sem confirmação de vigência -> registra incerteza e reduz pontuação
  const oldSource = evaluateTypedSources({
    title: 'Panela de pressão elétrica',
    topic: 'Segurança e funcionamento da panela de pressão elétrica',
    sources: [{
      type: 'official_manual',
      id: 'Manual Panela de Pressão Elétrica 2018',
      supports: 'Especificações de panela de pressão elétrica',
      verificationStatus: 'verified',
      consultedAt: '2018-01-01',
    }],
  }, ref);
  assert.ok(oldSource.sourceScore < 15);
  assert.equal(oldSource.evidenceQuality, 'PARCIAL');
  assert.ok(oldSource.uncertainties.some(u => /dias/i.test(u)));

  // Cobertura parcial de afirmações -> PARCIAL / MONITORAR
  const partial = scoreEditorialOpportunity({
    id: 'partial-claims',
    type: 'EVERGREEN',
    title: 'Guia de Panela de Pressão Elétrica',
    topic: 'Funcionamento e limites de pressão',
    pillar: 'casa',
    keywords: ['panela de pressão elétrica'],
    readerNeed: 'Compreender limites e manutenção do aparelho',
    claims: [
      { id: 'c1', text: 'Limite 4/5 da cuba', requiresProof: true },
      { id: 'c2', text: 'Consumo médio em kWh', requiresProof: true },
    ],
    sources: [{
      type: 'official_manual',
      id: 'Manual Panela de Pressão Elétrica',
      supports: 'Limite 4/5 da cuba em panela de pressão elétrica',
      coversClaims: ['c1'],
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
    }],
  }, { referenceDate: ref });
  assert.equal(partial.evidenceQuality, 'PARCIAL');
  assert.equal(partial.classification, 'MONITORAR');
});

await runTest('20 (4B.19.4). Estações contínuas (Verão 10/01, Inverno 10/08, limites e Festas Juninas)', async () => {
  const cal = loadSeasonalCalendar();
  const verao = cal.events.find(e => e.id === 'verao-calor');
  const inverno = cal.events.find(e => e.id === 'inverno-frio-ar-seco');
  const festas = cal.events.find(e => e.id === 'festas-juninas');

  // Verão: dia anterior, primeiro dia, 10/01, último dia, dia seguinte
  assert.equal(resolveSeasonalWindow(verao, new Date('2026-12-20T00:00:00Z'), cal.defaultWindows).phase, 'MONITORING');
  assert.equal(resolveSeasonalWindow(verao, new Date('2026-12-21T00:00:00Z'), cal.defaultWindows).phase, 'IN_SEASON');
  const veraoJan10 = resolveSeasonalWindow(verao, new Date('2027-01-10T00:00:00Z'), cal.defaultWindows);
  assert.equal(veraoJan10.phase, 'IN_SEASON');
  assert.equal(veraoJan10.isActiveWindow, true);
  assert.equal(resolveSeasonalWindow(verao, new Date('2027-03-20T00:00:00Z'), cal.defaultWindows).phase, 'IN_SEASON');
  assert.equal(resolveSeasonalWindow(verao, new Date('2027-03-21T00:00:00Z'), cal.defaultWindows).phase, 'POST_EVENT');

  // Inverno ativo em 10/08, enquanto Festas Juninas está INACTIVE
  const invernoAgo10 = resolveSeasonalWindow(inverno, new Date('2027-08-10T00:00:00Z'), cal.defaultWindows);
  assert.equal(invernoAgo10.phase, 'IN_SEASON');
  assert.equal(invernoAgo10.isActiveWindow, true);

  const festasAgo10 = resolveSeasonalWindow(festas, new Date('2027-08-10T00:00:00Z'), cal.defaultWindows);
  assert.equal(festasAgo10.phase, 'INACTIVE');
});

await runTest('21 (4B.19.4). Qualidade de artigos (título antigo revisado, corpo legado -> REVISAR, curto suficiente, longo superficial) e plurais', async () => {
  // Título 2024 + corpo revisado em 2026 -> NÃO atualiza automaticamente
  const titleOldRevised = assessExistingArticleQuality({
    title: 'Guia de Cafeteiras 2024',
    slug: 'cafeteiras-2024',
    description: 'Critérios objetivos para escolher cafeteira elétrica.',
    body: '## Critérios\nTexto atualizado em 2026.\n\n## Segurança\nConferir voltagem.',
    wordCount: 550,
    h2Count: 2,
    referenceYear: 2026,
  });
  assert.equal(titleOldRevised.needsUpdate, false);
  assert.equal(titleOldRevised.reviewAction, 'NENHUMA');

  // Sem ano no título + tecnologia antiga no corpo -> REVISAR
  const bodyOldTech = assessExistingArticleQuality({
    title: 'Guia de Notebooks para Estudo',
    slug: 'notebooks-estudo',
    description: 'Como avaliar notebooks para estudar.',
    body: '## Sistema\nFunciona com Windows 7 e porta USB 2.0.\n\n## Tela\nDetalhes.',
    wordCount: 500,
    h2Count: 2,
    referenceYear: 2026,
  });
  assert.equal(bodyOldTech.reviewAction, 'REVISAR');
  assert.equal(bodyOldTech.needsReview, true);
  assert.equal(bodyOldTech.needsUpdate, false);

  // Curto e suficiente
  const shortOk = assessExistingArticleQuality({
    title: 'Como limpar filtro de umidificador',
    slug: 'limpar-filtro',
    description: 'Passo a passo objetivo para higienizar o filtro.',
    body: '## Passo 1\nDesligue.\n\n## Passo 2\nLave com água.',
    wordCount: 240,
    h2Count: 2,
    referenceYear: 2026,
  });
  assert.equal(shortOk.profile, 'CURTO_MAS_SUFICIENTE');
  assert.equal(shortOk.needsUpdate, false);

  // Longo e superficial (650 palavras, 2 H2s, clichês)
  const longSuperficial = assessExistingArticleQuality({
    title: 'Guia Genérico',
    slug: 'guia-generico',
    description: 'Descrição válida suficiente para o teste.',
    body: '## Intro\nProduto de alta qualidade no mercado atual.\n\n## Conclusão\nVale ressaltar que é excelente escolha.',
    wordCount: 650,
    h2Count: 2,
    referenceYear: 2026,
  });
  assert.equal(longSuperficial.profile, 'LONGO_E_SUPERFICIAL');
  assert.equal(longSuperficial.needsReview, true);

  // Plurais e compostos
  assert.equal(normalizeEditorialToken('celulares'), 'celular');
  assert.equal(normalizeEditorialToken('talheres'), 'talher');
  assert.equal(normalizeEditorialToken('umidificadores'), 'umidificador');
  assert.equal(normalizeEditorialToken('panelas'), 'panela');
  assert.deepEqual(tokenizeEditorialText('Air Fryer elétrica'), ['fritadeira', 'eletrica']);
});

await runTest('22. Regressão adversarial 4B.19.6 — 14 cenários obrigatórios', () => {
  // 1) Modelos distintos na mesma categoria não geram DUPLICIDADE_PROVAVEL
  const overlapDistinct = analyzeInventoryOverlap(
    {
      title: 'Panela de Pressão Elétrica Electrolux PCC20',
      slug: 'panela-pressao-eletrica-electrolux-pcc20',
      category: 'casa',
      editorialIntent: 'analise_produto',
      keywords: ['panela', 'pressao', 'eletrica', 'electrolux', 'pcc20'],
    },
    {
      articles: [
        {
          slug: 'panela-pressao-eletrica-mondial-pe-38',
          title: 'Panela de Pressão Elétrica Mondial PE-38',
          category: 'casa',
          editorialIntent: 'analise_produto',
          keywords: ['panela', 'pressao', 'eletrica', 'mondial', 'pe38'],
        },
      ],
      products: [],
    },
  );
  assert.notEqual(overlapDistinct.duplicationType, 'DUPLICIDADE_PROVAVEL');
  assert.equal(overlapDistinct.exactOrNearDuplicate, false);

  // 2) Variações do mesmo modelo (PE-38 vs PE 38 / pe38) normalizam para a mesma identidade
  const idA = extractProductIdentity('Panela de Pressão Elétrica Mondial PE-38 127V');
  const idB = extractProductIdentity('Panela de Pressão Elétrica Mondial PE 38');
  assert.equal(idA.brand, 'mondial');
  assert.equal(idB.brand, 'mondial');
  assert.equal(idA.primaryModel, 'pe38');
  assert.equal(idB.primaryModel, 'pe38');

  const overlapSame = analyzeInventoryOverlap(
    {
      title: 'Panela de Pressão Elétrica Mondial PE-38',
      slug: 'panela-mondial-pe-38',
      category: 'casa',
      editorialIntent: 'analise_produto',
      keywords: ['panela', 'pressao', 'eletrica', 'mondial', 'pe38'],
    },
    {
      articles: [
        {
          slug: 'review-mondial-pe-38',
          title: 'Panela de Pressão Elétrica Mondial PE 38: vale a pena?',
          category: 'casa',
          editorialIntent: 'analise_produto',
          keywords: ['panela', 'pressao', 'eletrica', 'mondial', 'pe', '38'],
        },
      ],
      products: [],
    },
  );
  assert.ok(['DUPLICIDADE_PROVAVEL', 'DUPLICIDADE_EXATA'].includes(overlapSame.duplicationType));
  assert.equal(overlapSame.exactOrNearDuplicate, true);

  // 3) Manual do modelo PE-10 usado para pauta do modelo PE-38 -> MODELO_DIFERENTE
  const wrongModelRes = evaluateTypedSources(
    {
      title: 'Panela de Pressão Elétrica Mondial PE-38',
      claims: ['Potência nominal e capacidade de 4 litros do modelo PE-38'],
      sources: [
        {
          type: 'official_manual',
          title: 'Manual Oficial Mondial PE-10',
          verificationStatus: 'verified',
          consultedAt: '2026-10-10',
          supports: 'Potência nominal e capacidade de 4 litros do modelo PE-10',
          coversClaims: ['Potência nominal e capacidade de 4 litros do modelo PE-38'],
        },
      ],
    },
    '2026-12-02',
  );
  assert.ok(wrongModelRes.sourceDetails.some((d) => d.status === 'MODELO_DIFERENTE'));
  assert.equal(wrongModelRes.sourceScore, 0);

  // 4) Conflito de tensão 220V vs 127V -> CONFLITO_TENSAO
  const voltageConflictRes = evaluateTypedSources(
    {
      title: 'Fritadeira Elétrica Mondial AFN-40 127V',
      claims: ['Consumo elétrico em 127V'],
      sources: [
        {
          type: 'manufacturer_documentation',
          title: 'Ficha Técnica Mondial AFN-40 220V',
          verificationStatus: 'verified',
          consultedAt: '2026-10-10',
          supports: 'Especificação elétrica e consumo da versão 220V',
          coversClaims: ['Consumo elétrico em 127V'],
        },
      ],
    },
    '2026-12-02',
  );
  assert.ok(voltageConflictRes.sourceDetails.some((d) => d.status === 'CONFLITO_TENSAO'));
  assert.equal(voltageConflictRes.sourceScore, 0);

  // 5) supports genérico/vago é rejeitado
  const vagueRes = evaluateTypedSources(
    {
      title: 'Como escolher umidificador de ar',
      claims: ['Capacidade do reservatório em litros'],
      sources: [
        {
          type: 'official_manual',
          title: 'Manual Umidificador',
          verificationStatus: 'verified',
          consultedAt: '2026-10-10',
          supports: 'Informações gerais do produto',
          coversClaims: ['Capacidade do reservatório em litros'],
        },
      ],
    },
    '2026-12-02',
  );
  assert.equal(vagueRes.sourceScore, 0);
  assert.ok(vagueRes.sourceDetails.some((d) => d.status === 'SUPPORTS_INSUFICIENTE'));

  // 6) Data futura (2030-01-01) -> DATA_FUTURA_INVALIDA e 0 pontos
  const futureDateRes = evaluateTypedSources(
    {
      title: 'Guia de tomadas NBR 14136',
      claims: ['Corrente nominal de 10A e 20A conforme NBR 14136'],
      sources: [
        {
          type: 'regulatory_body',
          title: 'Norma ABNT NBR 14136',
          verificationStatus: 'verified',
          consultedAt: '2030-01-01',
          supports: 'Corrente nominal de 10A e 20A na norma NBR 14136',
          coversClaims: ['Corrente nominal de 10A e 20A conforme NBR 14136'],
        },
      ],
    },
    '2026-12-02',
  );
  assert.ok(futureDateRes.sourceDetails.some((d) => d.status === 'DATA_FUTURA_INVALIDA'));
  assert.equal(futureDateRes.sourceScore, 0);

  // 7) Data ausente ou inválida -> penalizada e não pontua como verificada completa
  const missingDateRes = evaluateTypedSources(
    {
      title: 'Guia de tomadas NBR 14136',
      claims: ['Corrente nominal de 10A e 20A'],
      sources: [
        {
          type: 'regulatory_body',
          title: 'Norma ABNT NBR 14136',
          verificationStatus: 'verified',
          supports: 'Corrente nominal de 10A e 20A para tomadas NBR 14136',
          coversClaims: ['Corrente nominal de 10A e 20A'],
        },
      ],
    },
    '2026-12-02',
  );
  assert.ok(missingDateRes.sourceDetails.some((d) => d.freshness === 'ATUALIDADE_NAO_CONFIRMADA'));
  assert.ok(missingDateRes.sourceScore < 15);

  // 8) Duas fontes complementares cobrindo c1 e c2 -> cobertura agregada de 100%
  const doc1 = Buffer.from('Tabela Inmetro Procel A Inverter 12000 BTUs.', 'utf8');
  const doc2 = Buffer.from('Ficha Técnica Fabricante Inverter 12000 BTUs: nível de ruído em decibéis da unidade interna.', 'utf8');
  const aggOkRes = evaluateTypedSources(
    {
      title: 'Ar-condicionado Inverter 12000 BTUs',
      claims: [
        { id: 'c1', text: 'Eficiência energética e selo Procel A do inverter', requiresProof: true },
        { id: 'c2', text: 'Nível de ruído em decibéis da unidade interna', requiresProof: true },
      ],
      sources: [
        {
          type: 'regulatory_body',
          id: 'Tabela Inmetro Procel Inverter 12000 BTUs',
          documentBytes: doc1,
          originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'inmetro.gov.br' },
          verificationStatus: 'documented',
          consultedAt: '2026-10-15',
          consultationProof: {
            method: 'official_doc_fetched',
            verifiedAt: '2026-10-15',
            issuer: 'Inmetro',
            documentIdentity: 'Tabela Inmetro Procel Inverter 12000 BTUs',
            sha256: crypto.createHash('sha256').update(doc1).digest('hex'),
          },
          supports: 'Classificação de eficiência energética e selo Procel A para ar-condicionado inverter 12000 BTUs',
          coversClaims: ['c1'],
        },
        {
          type: 'manufacturer_documentation',
          id: 'Ficha Técnica Inverter 12000 BTUs',
          documentBytes: doc2,
          originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'fabricante.com' },
          verificationStatus: 'documented',
          consultedAt: '2026-10-15',
          consultationProof: {
            method: 'official_doc_fetched',
            verifiedAt: '2026-10-15',
            issuer: 'Fabricante',
            documentIdentity: 'Ficha Técnica Inverter 12000 BTUs',
            sha256: crypto.createHash('sha256').update(doc2).digest('hex'),
          },
          supports: 'Especificação de nível de ruído em decibéis da unidade interna do ar-condicionado inverter 12000 BTUs',
          coversClaims: ['c2'],
        },
      ],
    },
    '2026-12-02',
  );
  assert.deepEqual(aggOkRes.claimCoverage, { required: 2, covered: 2, complete: true });
  assert.equal(aggOkRes.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(aggOkRes.validationLevels.authenticity, false);

  // 9) Duas fontes incompatíveis (modelo diferente / supports vago) não agregam cobertura
  const aggBadRes = evaluateTypedSources(
    {
      title: 'Panela de Pressão Elétrica Mondial PE-38',
      claims: [
        { id: 'c1', text: 'Capacidade de 4 litros da Mondial PE-38', requiresProof: true },
        { id: 'c2', text: 'Trava de segurança na tampa da Mondial PE-38', requiresProof: true },
      ],
      sources: [
        {
          type: 'official_manual',
          title: 'Manual Mondial PE-10',
          verificationStatus: 'verified',
          consultedAt: '2026-10-15',
          supports: 'Capacidade de 4 litros do modelo PE-10',
          coversClaims: ['c1'],
        },
        {
          type: 'manufacturer_documentation',
          title: 'Folheto Genérico',
          verificationStatus: 'verified',
          consultedAt: '2026-10-15',
          supports: 'Informações gerais do produto',
          coversClaims: ['c2'],
        },
      ],
    },
    '2026-12-02',
  );
  assert.deepEqual(aggBadRes.claimCoverage, { required: 2, covered: 0, complete: false });
  assert.equal(aggBadRes.sourceScore, 0);

  // 10) Artigo longo e superficial com 4 H2s, alta densidade de clichês e baixa densidade técnica
  const longSuperficialBody = `
## Vale a pena comprar?
Sem dúvida trata-se de um produto de alta qualidade no mercado atual, uma excelente escolha para o dia a dia.
## Principais benefícios
Vale ressaltar que ele oferece uma solução abrangente que atendeu às necessidades e faz toda a diferença na rotina.
## Como usar no dia a dia
Basta ligar e aproveitar um produto de alta qualidade que é excelente escolha no mercado atual para toda a família.
## Conclusão
Em conclusão, vale ressaltar que faz toda a diferença como solução abrangente no cotidiano de quem compra.
${'Um produto de alta qualidade que é excelente escolha no mercado atual para o dia a dia. '.repeat(26)}
  `.trim();
  const superficialAssess = assessExistingArticleQuality({
    title: 'Guia de compra completo',
    slug: 'guia-superficial',
    description: 'Análise geral de compra e uso no dia a dia doméstico.',
    body: longSuperficialBody,
    date: '2026-06-01',
    referenceYear: 2026,
  });
  assert.equal(superficialAssess.profile, 'LONGO_E_SUPERFICIAL');

  // 11) Artigo adequado com 1 clichê ocasional e conteúdo técnico sólido
  const solidBody = `
## Potência e consumo em kWh
Um aparelho de 1200W operando por 1 hora consome 1,2 kWh, exigindo tomada de 10A conforme NBR 14136 em rede 127V ou 220V.
## Capacidade útil e material do cesto
O cesto de 4,5 litros em aço inox suporta até 900g por ciclo a 200 °C com temporizador de 60 minutos e desligamento automático.
## Segurança e manutenção
A trava mecânica impede abertura sob 80 kPa de pressão; limpe a válvula em dB abaixo de 65 dB após resfriamento.
É uma ótima opção quando dimensionada corretamente ao espaço da cozinha.
${'Verifique sempre a etiqueta do Inmetro, a corrente nominal em amperes e a bitola do fio antes da instalação elétrica. '.repeat(14)}
  `.trim();
  const solidAssess = assessExistingArticleQuality({
    title: 'Como dimensionar fritadeira e tomada',
    slug: 'como-dimensionar-fritadeira',
    description: 'Critérios técnicos de potência, capacidade e segurança.',
    body: solidBody,
    date: '2026-08-01',
    referenceYear: 2026,
  });
  assert.equal(solidAssess.profile, 'COMPLETO_E_ADEQUADO');

  // 12) Comparação histórica ("Diferente do antigo USB 2.0, o USB-C oferece maior taxa") NÃO dispara REVISAR
  const histAssess = assessExistingArticleQuality({
    title: 'Guia de cabos USB-C modernos',
    slug: 'guia-cabos-usbc',
    description: 'Diferenças de taxa e potência em cabos USB-C.',
    body: `
## Padrão USB-C atual
Diferente do antigo USB 2.0, o USB-C oferece maior taxa de transferência de 10 Gbps e Power Delivery de até 100W em 20V/5A.
## Escolha da bitola e certificação
Prefira cabos certificados com chip e-Marker para suportar 5A sem aquecimento excessivo em notebooks e smartphones.
${'Confira a especificação de potência em watts, corrente em amperes e blindagem do conector antes da compra. '.repeat(16)}
    `.trim(),
    date: '2026-09-01',
    referenceYear: 2026,
  });
  assert.notEqual(histAssess.profile, 'REVISAR');

  // 13) Tecnologia legada recomendada como atual -> dispara REVISAR
  const legacyRecAssess = assessExistingArticleQuality({
    title: 'Melhor smartphone básico',
    slug: 'melhor-smartphone-basico',
    description: 'Recomendações atuais para escolher smartphone básico.',
    body: `
## Conexão recomendada
Recomendamos escolher um aparelho com entrada micro-USB e Windows 7 no notebook para sincronizar seus arquivos hoje em dia.
## Armazenamento
Verifique modelos com 64 GB e tela de 6,5 polegadas para uso cotidiano.
${'Avalie sempre a capacidade de bateria em mAh e a garantia oficial do fabricante no Brasil. '.repeat(16)}
    `.trim(),
    date: '2025-05-01',
    referenceYear: 2026,
  });
  assert.equal(legacyRecAssess.profile, 'REVISAR');

  // 14) stillValid: true sem proveniência completa -> penalizado com VALIDADE_NAO_CONFIRMADA
  const bareValidRes = evaluateTypedSources(
    {
      title: 'Guia de tomada 10A e 20A',
      claims: ['Corrente nominal de 10A e 20A'],
      sources: [
        {
          type: 'regulatory_body',
          title: 'ABNT NBR 14136',
          verificationStatus: 'verified',
          consultedAt: '2026-10-15',
          stillValid: true,
          supports: 'Especificação de pinos e corrente nominal de 10A e 20A',
          coversClaims: ['Corrente nominal de 10A e 20A'],
        },
      ],
    },
    '2026-12-02',
  );
  assert.ok(bareValidRes.sourceDetails.some((d) => d.freshness === 'VALIDADE_NAO_CONFIRMADA'));
});

console.log(`\n📊 Resultado 4B.19.2: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
