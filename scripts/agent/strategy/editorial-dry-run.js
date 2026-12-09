/**
 * editorial-dry-run.js — Executor DRY-RUN do Motor Editorial Evergreen + Sazonal
 * AchadoCerto.VIP — Etapa 4B.19
 *
 * Responsabilidade:
 *  1. Ler o inventário real do repositório (read-only).
 *  2. Executar os motores Evergreen e Sazonal de forma independente.
 *  3. Comparar oportunidades com artigos existentes para evitar duplicidade.
 *  4. Pontuar e classificar cada oportunidade (PRODUZIR | MONITORAR | ATUALIZAR | REJEITAR).
 *  5. Emitir relatório estruturado sem modificar artigos, catálogo, links ou workflows.
 */

import { loadEditorialInventory } from './inventory-analyzer.js';
import { generateEvergreenOpportunities, DEFAULT_EVERGREEN_THEMES } from './evergreen-engine.js';
import { generateSeasonalOpportunities, loadSeasonalCalendar } from './seasonal-calendar.js';
import { scoreEditorialOpportunity } from './opportunity-scorer.js';

/**
 * Executa a simulação completa de descoberta e classificação editorial em DRY-RUN.
 *
 * @param {object} [params]
 * @param {Date|string} [params.referenceDate]
 * @param {string} [params.blogDir]
 * @param {string} [params.productsDir]
 * @param {object} [params.inventory] - Injeção opcional de inventário (útil em testes)
 * @param {object} [params.calendar] - Injeção opcional de calendário
 * @param {Array<object>} [params.evergreenSeeds] - Injeção opcional de sementes evergreen
 * @param {Record<string, Array<object>>} [params.productsByOpportunityId] - Produtos já validados (opcional)
 * @param {boolean} [params.marketplaceUnavailable] - Simula indisponibilidade de marketplaces
 * @param {boolean} [params.includeInactiveSeasonal]
 */
export function runEditorialStrategyDryRun({
  referenceDate = new Date(),
  blogDir,
  productsDir,
  inventory = null,
  calendar = loadSeasonalCalendar(),
  evergreenSeeds = DEFAULT_EVERGREEN_THEMES,
  productsByOpportunityId = {},
  marketplaceUnavailable = false,
  includeInactiveSeasonal = false,
} = {}) {
  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const resolvedInventory = inventory || loadEditorialInventory({ blogDir, productsDir });

  const evergreenRaw = generateEvergreenOpportunities({
    inventory: resolvedInventory,
    themeSeeds: evergreenSeeds,
    includeInventoryRefresh: true,
  });

  const seasonalRaw = generateSeasonalOpportunities({
    referenceDate: refDate,
    calendar,
    inventory: resolvedInventory,
    includeInactive: includeInactiveSeasonal,
  });

  const allRaw = [...evergreenRaw, ...seasonalRaw];
  const evaluated = allRaw.map((opp) =>
    scoreEditorialOpportunity(opp, {
      referenceDate: refDate,
      associatedProducts: marketplaceUnavailable ? [] : (productsByOpportunityId[opp.id] || []),
      marketplaceUnavailable,
    })
  );

  const byClassification = {
    PRODUZIR: evaluated.filter(e => e.classification === 'PRODUZIR'),
    ATUALIZAR: evaluated.filter(e => e.classification === 'ATUALIZAR'),
    REVISAR: evaluated.filter(e => e.classification === 'REVISAR'),
    MONITORAR: evaluated.filter(e => e.classification === 'MONITORAR'),
    REJEITAR: evaluated.filter(e => e.classification === 'REJEITAR'),
  };

  for (const key of Object.keys(byClassification)) {
    byClassification[key].sort((a, b) => b.score - a.score);
  }

  return {
    mode: 'dry-run',
    executedAt: new Date().toISOString(),
    referenceDate: refDate.toISOString().slice(0, 10),
    sideEffects: {
      articlesModified: false,
      articlesPublished: false,
      catalogWritten: false,
      paidAiCalled: false,
      externalApisCalled: false,
    },
    inventorySummary: {
      totalArticles: resolvedInventory.totalArticles,
      totalProducts: resolvedInventory.totalProducts,
      categoryCounts: resolvedInventory.categoryCounts,
    },
    summary: {
      totalEvaluated: evaluated.length,
      evergreenCount: evergreenRaw.length,
      seasonalCount: seasonalRaw.length,
      producirCount: byClassification.PRODUZIR.length,
      atualizarCount: byClassification.ATUALIZAR.length,
      revisarCount: byClassification.REVISAR.length,
      monitorarCount: byClassification.MONITORAR.length,
      rejeitarCount: byClassification.REJEITAR.length,
    },
    opportunities: evaluated,
    byClassification,
  };
}
