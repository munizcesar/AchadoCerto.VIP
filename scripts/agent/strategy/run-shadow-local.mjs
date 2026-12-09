#!/usr/bin/env node
/**
 * run-shadow-local.mjs — Executor Local Controlado do Shadow Mode
 * AchadoCerto.VIP — Etapa 4B.20.1
 *
 * Executa o Shadow Mode sobre o inventário real em modo estritamente local
 * e somente leitura, sem acionar Groq, Serper, Shopee, Amazon ou escrita editorial.
 *
 * Uso:
 *   node scripts/agent/strategy/run-shadow-local.mjs
 *   node scripts/agent/strategy/run-shadow-local.mjs --date 2026-12-02 --product "Panela de Pressão Elétrica Mondial PE-38 5L" --category casa
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createEditorialPlan } from '../content/editorial-planner.js';
import { resetShadowCache } from './shadow-mode.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..', '..');

export function compareShadowReports(previousReport, currentReport) {
  if (!previousReport || !currentReport) {
    return {
      comparable: false,
      reason: 'Histórico insuficiente para comparação (relatório anterior ausente).',
    };
  }

  const prevM = previousReport.metrics || {};
  const currM = currentReport.metrics || {};

  return {
    comparable: true,
    previousVersion: previousReport.engineVersion,
    currentVersion: currentReport.engineVersion,
    previousDate: previousReport.referenceDate,
    currentDate: currentReport.referenceDate,
    deltas: {
      totalEvaluated: (currM.totalEvaluated ?? 0) - (prevM.totalEvaluated ?? 0),
      totalRealDivergences: (currM.totalRealDivergences ?? 0) - (prevM.totalRealDivergences ?? 0),
      producirCount: (currM.producirCount ?? 0) - (prevM.producirCount ?? 0),
      monitorarCount: (currM.monitorarCount ?? 0) - (prevM.monitorarCount ?? 0),
      atualizarCount: (currM.atualizarCount ?? 0) - (prevM.atualizarCount ?? 0),
      rejeitarCount: (currM.rejeitarCount ?? 0) - (prevM.rejeitarCount ?? 0),
    },
  };
}

export function runControlledLocalShadow({
  referenceDate = '2026-12-02T00:00:00Z',
  productName = 'Panela de Pressão Elétrica Mondial PE-38 5L',
  category = 'casa',
  sources = ['https://exemplo.com/manual'],
  compareWithPath = null,
  persistReport = true,
} = {}) {
  resetShadowCache();
  let shadowResult = null;

  const plan = createEditorialPlan(
    {
      product_name: productName,
      category,
      subcategory: 'geral',
      brand: '',
      active_ingredients: [],
    },
    {
      benefits: ['Critérios objetivos de uso doméstico'],
      mechanisms: [],
      contraindications: [],
      sources,
    },
    {
      shadowMode: true,
      referenceDate,
      rootDir: ROOT,
      blogDir: path.join(ROOT, 'src', 'content', 'blog'),
      productsDir: path.join(ROOT, 'src', 'content', 'products'),
      persistReport,
      preserveHistory: true,
      onShadowResult: (res) => {
        shadowResult = res;
      },
    }
  );

  let historyComparison = { comparable: false, reason: 'Nenhum histórico anterior informado para comparação.' };
  if (compareWithPath && fs.existsSync(compareWithPath)) {
    const prev = JSON.parse(fs.readFileSync(compareWithPath, 'utf8'));
    historyComparison = compareShadowReports(prev, shadowResult?.report);
  }

  return {
    plan,
    shadowResult,
    historyComparison,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
  };

  const out = runControlledLocalShadow({
    referenceDate: getArg('--date', '2026-12-02T00:00:00Z'),
    productName: getArg('--product', 'Panela de Pressão Elétrica Mondial PE-38 5L'),
    category: getArg('--category', 'casa'),
    compareWithPath: getArg('--compare', null),
  });

  console.log(out.shadowResult?.textSummary || 'Falha ao gerar resumo');
  console.log(`Relatório principal: ${out.shadowResult?.persistedPath || 'em memória'}`);
  console.log(`Histórico preservado: ${out.shadowResult?.historyPath || 'N/A'}`);
  console.log(`Comparação de histórico: ${JSON.stringify(out.historyComparison)}`);
}
