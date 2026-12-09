#!/usr/bin/env node
/**
 * shadow-mode.js — Adaptador de Integração em Modo Sombra (Shadow Mode)
 * AchadoCerto.VIP — Etapas 4B.20 / 4B.20.1
 *
 * Responsabilidade:
 * - Executar o motor editorial (Evergreen + Sazonal + Análise de Inventário + Evidências)
 *   em paralelo ao planejador atual (`editorial-planner.js`), exclusivamente em modo observação.
 * - Separar explicitamente decisões comparáveis, oportunidades estratégicas exclusivas,
 *   associações pendentes/ambíguas (`SEM_CORRESPONDENCIA`) e divergências reais (`DIVERGENCIA_REAL`).
 * - Preservar rastreabilidade e proveniência de fontes sem converter URLs textuais em verificadas.
 * - Exigir contexto controlado explícito para ativação da feature flag.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  analyzeInventoryOverlap,
  extractProductIdentity,
  loadEditorialInventory,
  tokenizeEditorialText,
} from './inventory-analyzer.js';
import { safeReadAuthorizedLocalFile, scoreEditorialOpportunity } from './opportunity-scorer.js';
import { runEditorialStrategyDryRun } from './editorial-dry-run.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, '..', '..', '..');

export const SHADOW_ENGINE_VERSION = '4B.20.1-shadow-v2';
export const VALID_CLASSIFICATIONS = new Set([
  'PRODUZIR',
  'MONITORAR',
  'ATUALIZAR',
  'REVISAR',
  'REJEITAR',
]);

export const COMPARISON_CATEGORIES = new Set([
  'DECISAO_COMPARAVEL',
  'OPORTUNIDADE_ESTRATEGICA',
  'SEM_CORRESPONDENCIA',
  'DIVERGENCIA_REAL',
]);

const SENSITIVE_KEY_PATTERN = /(?:price|preco|commission|comissao|payout|token|secret|password|apikey|api_key|credential|^auth$|authorization|authHeader|authToken|cookie|documentBytes|documentContent|rawContent|fileContent|privateKey)/i;

const shadowCycleCache = new Map();
let activeShadowExecution = false;

/**
 * Verifica se o ambiente atual é controlado (nunca CI/GitHub Actions/produção).
 */
export function isControlledShadowEnvironment(options = {}) {
  if (options?.forceUncontrolledForTest === true) return false;
  if (process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true') return false;
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') return false;
  return true;
}

/**
 * Determina se o Shadow Mode está explicitamente ativado em contexto controlado.
 * Desativado por padrão em todos os contextos não controlados.
 */
export function isShadowModeEnabled(options = {}) {
  if (!isControlledShadowEnvironment(options)) {
    return false;
  }
  if (typeof options?.shadowMode === 'boolean') {
    return options.shadowMode;
  }
  const envFlag = String(process.env.EDITORIAL_SHADOW_MODE || '').trim().toLowerCase();
  const envContext = String(process.env.EDITORIAL_SHADOW_CONTEXT || '').trim().toLowerCase();
  return (envFlag === 'true' || envFlag === '1') && envContext === 'local_controlled';
}

/**
 * Limpa o cache interno (uso em testes controlados).
 */
export function resetShadowCache() {
  shadowCycleCache.clear();
}

/**
 * Remove recursivamente quaisquer campos sensíveis (preços, comissões, tokens, credenciais).
 */
export function sanitizeShadowPayload(value) {
  if (Array.isArray(value)) {
    return value.map(item => sanitizeShadowPayload(item));
  }
  if (value && typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) continue;
      clean[k] = sanitizeShadowPayload(v);
    }
    return clean;
  }
  return value;
}

/**
 * Preserva proveniência das fontes de `knowledge.sources` sem inventar evidências
 * nem converter URLs textuais simples em fontes verificadas.
 * Se uma fonte declarar `localPath`, valida se o arquivo existe e é legível.
 */
export function buildSourcesFromKnowledge(canonicalProduct, knowledge, referenceDate, fileReader = fs, options = {}) {
  const sources = [];
  const provenanceNotes = [];
  const productName = canonicalProduct?.product_name || 'Produto';
  const refIsoDate = new Date(referenceDate).toISOString().slice(0, 10);

  if (knowledge && Array.isArray(knowledge.sources) && knowledge.sources.length > 0) {
    for (let i = 0; i < knowledge.sources.length; i++) {
      const src = knowledge.sources[i];
      if (typeof src === 'string') {
        sources.push({
          type: 'unverified_reference',
          id: `knowledge-url-${i + 1}`,
          url: src,
          supports: `Referência textual (URL) associada a ${productName} sem comprovação documental`,
          verificationStatus: 'unverified',
          provenanceOrigin: 'knowledge_url_string',
        });
        provenanceNotes.push(`Fonte ${i + 1} é apenas URL textual (${src}); mantida como unverified_reference.`);
      } else if (src && typeof src === 'object') {
        const cloned = {
          type: src.type || 'unverified_reference',
          id: src.id || `knowledge-src-${i + 1}`,
          url: src.url,
          localPath: src.localPath,
          issuer: src.issuer,
          documentModel: src.documentModel,
          documentVersion: src.documentVersion,
          documentIdentity: src.documentIdentity,
          normId: src.normId,
          supports: src.supports || '',
          verificationStatus: src.verificationStatus || 'unverified',
          consultedAt: src.consultedAt,
          publishedAt: src.publishedAt,
          stillValid: src.stillValid,
          stillValidEvidence: src.stillValidEvidence,
          consultationProof: src.consultationProof,
          originAttestation: src.originAttestation,
          localVerified: src.localVerified,
          documentAccessible: src.documentAccessible,
          documentBytes: src.documentBytes,
          documentContent: src.documentContent,
          sha256: src.sha256,
          coversClaims: src.coversClaims,
          scope: src.scope,
          appliesTo: src.appliesTo,
          provenanceOrigin: src.provenanceOrigin || 'knowledge_typed_object',
          ...(src.trustDocument !== undefined ? { trustDocument: src.trustDocument } : {}),
          ...(src.trustDocumentContent !== undefined ? { trustDocumentContent: src.trustDocumentContent } : {}),
          ...(src.trustDocumentPages !== undefined ? { trustDocumentPages: src.trustDocumentPages } : {}),
          ...(src.trustEvidences !== undefined ? { trustEvidences: src.trustEvidences } : {}),
          ...(src.trustClaims !== undefined ? { trustClaims: src.trustClaims } : {}),
          ...(src.publicKeys !== undefined ? { publicKeys: src.publicKeys } : {}),
          ...(src.manifest !== undefined ? { manifest: src.manifest } : {}),
          ...(src.recoveryReference !== undefined ? { recoveryReference: src.recoveryReference } : {}),
        };

        if (cloned.localPath) {
          const localRead = safeReadAuthorizedLocalFile(cloned.localPath, {
            fileSystem: fileReader,
            ...(options?.authorizedSourceRoots ? { authorizedRoots: options.authorizedSourceRoots } : {}),
          });
          if (!localRead.ok) {
            cloned.verificationStatus = 'unverified';
            cloned.type = 'unverified_reference';
            cloned.provenanceStatus = localRead.code;
            provenanceNotes.push(`${localRead.reason}; fonte rebaixada para unverified_reference.`);
          } else {
            cloned.provenanceStatus = 'ARQUIVO_LOCAL_LEGIVEL';
          }
        }

        sources.push(cloned);
      }
    }
  } else if (knowledge && Array.isArray(knowledge.benefits) && knowledge.benefits.length > 0) {
    sources.push({
      type: 'unverified_reference',
      id: 'knowledge-summary',
      supports: `Resumo de benefícios para ${productName} sem fonte técnica primária`,
      verificationStatus: 'unverified',
      consultedAt: refIsoDate,
      provenanceOrigin: 'knowledge_benefits_only',
    });
    provenanceNotes.push('Apenas resumo de benefícios sem fonte documental primária.');
  } else {
    provenanceNotes.push('Nenhuma fonte informada no contexto do planejador atual.');
  }

  return { sources, provenanceNotes };
}

/**
 * Avalia o produto/pauta recebido pelo planejador atual usando os módulos de estratégia.
 */
function evaluateCurrentPlannerCandidate({
  canonicalProduct,
  knowledge,
  currentPlan,
  inventory,
  referenceDate,
  fileReader,
  authorizedSourceRoots,
  trustOptions = {},
}) {
  const productName = canonicalProduct?.product_name || 'Produto não identificado';
  const category = canonicalProduct?.category || 'geral';
  const keywords = [
    currentPlan?.primary_keyword,
    ...(Array.isArray(currentPlan?.secondary_keywords) ? currentPlan.secondary_keywords : []),
    canonicalProduct?.subcategory,
    canonicalProduct?.brand,
  ].filter(Boolean);

  const { sources, provenanceNotes } = buildSourcesFromKnowledge(
    canonicalProduct,
    knowledge,
    referenceDate,
    fileReader,
    { authorizedSourceRoots }
  );

  const opportunity = {
    id: `current-plan:${String(productName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)}`,
    type: 'EVERGREEN',
    title: productName,
    topic: `Avaliação editorial de ${productName}`,
    pillar: category,
    category,
    keywords,
    readerNeed: `Orientar escolha e critérios técnicos sobre ${productName}`,
    recommendedFormat: 'guia_produto',
    justification: 'Candidato submetido ao planejador editorial atual.',
    sources,
    requiresHumanReview: category === 'saude',
  };

  const overlap = analyzeInventoryOverlap(opportunity, inventory);
  const scored = scoreEditorialOpportunity(
    { ...opportunity, inventoryOverlap: overlap },
    { referenceDate, authorizedSourceRoots, ...trustOptions }
  );

  return { scored, provenanceNotes, sourcesCount: sources.length };
}

/**
 * Busca correspondência segura entre o candidato atual e as oportunidades do motor novo.
 * Bloqueia associação quando há conflito de modelo/marca ou ambiguidade entre candidatas.
 */
export function findSafeOpportunityMatch(candidateName, dryRunOpportunities) {
  const candidateTokens = new Set(tokenizeEditorialText(candidateName || ''));
  if (candidateTokens.size === 0) {
    return { status: 'SEM_CORRESPONDENCIA', match: null, reason: 'Candidato sem tokens identificáveis.' };
  }

  const candidateIdentity = extractProductIdentity(candidateName || '');
  const scoredCandidates = [];

  for (const opp of dryRunOpportunities || []) {
    const oppTokens = tokenizeEditorialText(opp.title || '');
    if (oppTokens.length === 0) continue;

    const oppIdentity = extractProductIdentity(`${opp.title || ''} ${opp.topic || ''}`);

    // Bloqueia associação se ambos identificam modelos diferentes (ex.: PCC20 vs PE-38)
    if (
      candidateIdentity.primaryModel &&
      oppIdentity.primaryModel &&
      candidateIdentity.primaryModel !== oppIdentity.primaryModel
    ) {
      continue;
    }

    // Bloqueia associação se ambos identificam marcas diferentes (ex.: Electrolux vs Mondial)
    if (
      candidateIdentity.brand &&
      oppIdentity.brand &&
      candidateIdentity.brand !== oppIdentity.brand
    ) {
      continue;
    }

    let hits = 0;
    for (const t of oppTokens) {
      if (candidateTokens.has(t)) hits++;
    }
    const overlapRatio = hits / Math.max(candidateTokens.size, oppTokens.length);
    const hasModelMatch = Boolean(
      candidateIdentity.primaryModel &&
      oppIdentity.primaryModel &&
      candidateIdentity.primaryModel === oppIdentity.primaryModel
    );

    if (hasModelMatch || (hits >= 3 && overlapRatio >= 0.45)) {
      scoredCandidates.push({
        opp,
        score: hasModelMatch ? Math.max(overlapRatio, 0.9) : overlapRatio,
      });
    }
  }

  if (scoredCandidates.length === 0) {
    return {
      status: 'SEM_CORRESPONDENCIA',
      match: null,
      reason: 'Nenhuma oportunidade do motor estratégico atende aos critérios de correspondência segura.',
    };
  }

  scoredCandidates.sort((a, b) => b.score - a.score);
  if (scoredCandidates.length >= 2 && Math.abs(scoredCandidates[0].score - scoredCandidates[1].score) < 0.08) {
    return {
      status: 'SEM_CORRESPONDENCIA',
      match: null,
      ambiguous: true,
      reason: `Associação ambígua entre "${scoredCandidates[0].opp.opportunityId}" e "${scoredCandidates[1].opp.opportunityId}".`,
    };
  }

  return {
    status: 'DECISAO_COMPARAVEL',
    match: scoredCandidates[0].opp,
    score: Number(scoredCandidates[0].score.toFixed(3)),
    reason: 'Correspondência segura confirmada sem conflito de marca/modelo.',
  };
}

function mapComparisonRecord({
  opportunityId,
  type,
  theme,
  currentDecision,
  newEngineResult,
  comparisonCategory,
  divergenceReason,
  provenanceNotes = [],
  evidenceLimitation = null,
}) {
  const engineClass = VALID_CLASSIFICATIONS.has(newEngineResult?.classification)
    ? newEngineResult.classification
    : 'MONITORAR';

  const isComparable = comparisonCategory === 'DECISAO_COMPARAVEL' || comparisonCategory === 'DIVERGENCIA_REAL';

  const trustEval = newEngineResult?.trustEvaluation
    ? {
        ...newEngineResult.trustEvaluation,
        divergesFromCurrentDecision:
          isComparable &&
          currentDecision === 'PRODUZIR' &&
          newEngineResult.trustEvaluation.overallStatus !== 'DOCUMENTAL_DISPONIVEL',
      }
    : undefined;

  return {
    opportunityId,
    type,
    theme,
    comparisonCategory,
    currentPlannerDecision: isComparable ? currentDecision : 'NAO_AVALIADO_PELO_ATUAL',
    newEngineClassification: engineClass,
    editorialScore: newEngineResult?.score ?? null,
    evidenceQuality: newEngineResult?.evidenceQuality ?? 'INSUFICIENTE',
    duplicityRisk: newEngineResult?.duplicityRisk ?? 'NONE',
    seasonalCompatibility: newEngineResult?.seasonalContext?.phase ?? 'NAO_SAZONAL',
    publicationReadiness: newEngineResult?.publicationReadiness ?? { readyForPublication: false },
    recommendationReason: newEngineResult?.nextAction || newEngineResult?.justification || '',
    provenanceNotes,
    evidenceLimitation,
    divergenceReason,
    ...(trustEval ? { trustEvaluation: trustEval } : {}),
  };
}

/**
 * Gera resumo textual legível do relatório de comparação em modo sombra.
 */
export function formatShadowReportSummary(report) {
  if (!report) return 'Relatório shadow indisponível.';
  const m = report.metrics || {};
  const lines = [
    `=== RELATÓRIO SHADOW MODE (${report.engineVersion}) ===`,
    `Data de referência: ${report.referenceDate} | Tempo: ${m.executionTimeMs ?? 0}ms`,
    `Estratégicas: ${m.totalStrategicOpportunities ?? 0} | Comparáveis: ${m.totalComparableDecisions ?? 0} | Correspondências: ${m.totalMatches ?? 0} | Divergências reais: ${m.totalRealDivergences ?? 0} | Exclusivas motor novo: ${m.totalExclusiveNewEngine ?? 0} | Associações pendentes: ${m.totalPendingAssociations ?? 0}`,
    `Classificações -> PRODUZIR: ${m.producirCount ?? 0}, MONITORAR: ${m.monitorarCount ?? 0}, ATUALIZAR: ${m.atualizarCount ?? 0}, REVISAR: ${m.revisarCount ?? 0}, REJEITAR: ${m.rejeitarCount ?? 0}`,
    `Erros de avaliação: ${m.evaluationErrors ?? 0}`,
  ];

  const divergentItems = (report.comparisons || []).filter(c => c.comparisonCategory === 'DIVERGENCIA_REAL');
  if (divergentItems.length > 0) {
    lines.push('--- Divergências reais ---');
    for (const item of divergentItems.slice(0, 5)) {
      lines.push(`• [${item.opportunityId}] Atual=${item.currentPlannerDecision} vs Novo=${item.newEngineClassification} (Score=${item.editorialScore}) — ${item.divergenceReason}`);
    }
  }

  return lines.join('\n');
}

/**
 * Executa a avaliação paralela em modo sombra, sem efeitos colaterais no fluxo principal.
 */
export function runEditorialShadowEvaluation({
  canonicalProduct,
  knowledge,
  currentPlan,
  referenceDate = new Date(),
  blogDir,
  productsDir,
  rootDir = DEFAULT_ROOT,
  maxExecutionMs = 1500,
  persistReport = true,
  preserveHistory = true,
  reportDir,
  forceRefresh = false,
  dryRunRunner = runEditorialStrategyDryRun,
  inventoryLoader = loadEditorialInventory,
  fileReader = fs,
  reportWriter,
  authorizedSourceRoots,
  trustOptions = {},
} = {}) {
  const startedAt = Date.now();
  const refDateObj = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const refIso = Number.isNaN(refDateObj.getTime()) ? new Date().toISOString() : refDateObj.toISOString();

  if (activeShadowExecution) {
    return {
      executed: false,
      skippedReason: 'reentrant_execution_blocked',
      engineVersion: SHADOW_ENGINE_VERSION,
      referenceDate: refIso,
    };
  }

  activeShadowExecution = true;
  let evaluationErrors = 0;

  try {
    const resolvedBlogDir = blogDir || path.join(rootDir, 'src', 'content', 'blog');
    const resolvedProductsDir = productsDir || path.join(rootDir, 'src', 'content', 'products');
    const cacheKey = `${refIso.slice(0, 10)}|${resolvedBlogDir}|${resolvedProductsDir}`;

    let cachedBase = !forceRefresh ? shadowCycleCache.get(cacheKey) : null;
    if (!cachedBase) {
      const inventory = inventoryLoader({
        blogDir: resolvedBlogDir,
        productsDir: resolvedProductsDir,
        referenceYear: refDateObj.getUTCFullYear(),
      });

      if (Date.now() - startedAt > maxExecutionMs) {
        throw new Error(`Limite de execução excedido (${maxExecutionMs}ms) após carregar inventário`);
      }

      const dryRunResult = dryRunRunner({
        referenceDate: refDateObj,
        blogDir: resolvedBlogDir,
        productsDir: resolvedProductsDir,
      });

      if (!dryRunResult || !Array.isArray(dryRunResult.opportunities)) {
        throw new Error('Motor sombra retornou resultado vazio ou inválido');
      }

      cachedBase = { inventory, dryRunResult };
      shadowCycleCache.set(cacheKey, cachedBase);
    }

    const { inventory, dryRunResult } = cachedBase;
    const comparisons = [];
    let matchedDryRunId = null;
    let pendingAssociation = false;

    // 1) Avaliar o candidato do planejador atual (se presente)
    if (canonicalProduct && canonicalProduct.product_name) {
      try {
        const { scored, provenanceNotes } = evaluateCurrentPlannerCandidate({
          canonicalProduct,
          knowledge,
          currentPlan,
          inventory,
          referenceDate: refDateObj,
          fileReader,
          authorizedSourceRoots,
          trustOptions,
        });

        const matchEval = findSafeOpportunityMatch(canonicalProduct.product_name, dryRunResult.opportunities);
        if (matchEval.status === 'DECISAO_COMPARAVEL' && matchEval.match) {
          matchedDryRunId = matchEval.match.opportunityId;
        } else if (matchEval.ambiguous) {
          pendingAssociation = true;
        }

        const currentDecision = currentPlan ? 'PRODUZIR' : 'MONITORAR';
        const isDivergent = currentDecision !== scored.classification;
        const comparisonCategory = isDivergent ? 'DIVERGENCIA_REAL' : 'DECISAO_COMPARAVEL';
        const divergenceReason = isDivergent
          ? `Planejador atual indica ${currentDecision}; motor novo classifica como ${scored.classification} (${scored.evidenceQuality} / ${scored.duplicationType}).`
          : `Ambos os sistemas indicam ${scored.classification}.`;

        const evidenceLimitation = matchedDryRunId && scored.evidenceQuality !== matchEval.match.evidenceQuality
          ? `Oportunidade estratégica "${matchedDryRunId}" usa fonte curada (${matchEval.match.evidenceQuality}), enquanto o fluxo do planejador atual recebeu apenas ${provenanceNotes.join(' ')}`
          : null;

        comparisons.push(
          mapComparisonRecord({
            opportunityId: scored.opportunityId,
            type: 'PRODUTO_ATUAL',
            theme: canonicalProduct.product_name,
            currentDecision,
            newEngineResult: scored,
            comparisonCategory,
            divergenceReason,
            provenanceNotes,
            evidenceLimitation,
          })
        );
        if (matchedDryRunId) {
          comparisons[0].matchedDryRunId = matchedDryRunId;
        }
      } catch {
        evaluationErrors++;
      }
    }

    // 2) Classificar oportunidades do motor estratégico sem contaminar divergências reais
    for (const opp of dryRunResult.opportunities) {
      if (Date.now() - startedAt > maxExecutionMs) {
        evaluationErrors++;
        break;
      }
      if (matchedDryRunId && opp.opportunityId === matchedDryRunId) continue;

      const isPending = pendingAssociation;
      const category = isPending ? 'SEM_CORRESPONDENCIA' : 'OPORTUNIDADE_ESTRATEGICA';
      const reason = isPending
        ? 'Associação pendente por ambiguidade com o candidato do planejador atual.'
        : 'Oportunidade exclusiva do motor estratégico (Evergreen/Sazonal) sem equivalente no planejador atual.';

      comparisons.push(
        mapComparisonRecord({
          opportunityId: opp.opportunityId,
          type: opp.type,
          theme: opp.title,
          currentDecision: 'NAO_AVALIADO_PELO_ATUAL',
          newEngineResult: opp,
          comparisonCategory: category,
          divergenceReason: reason,
        })
      );
    }

    const counts = {
      producirCount: 0,
      monitorarCount: 0,
      atualizarCount: 0,
      revisarCount: 0,
      rejeitarCount: 0,
    };

    let totalComparableDecisions = 0;
    let totalMatches = 0;
    let totalRealDivergences = 0;
    let totalExclusiveNewEngine = 0;
    let totalPendingAssociations = 0;

    for (const c of comparisons) {
      if (c.comparisonCategory === 'DECISAO_COMPARAVEL' || c.comparisonCategory === 'DIVERGENCIA_REAL') {
        totalComparableDecisions++;
        totalMatches++;
        if (c.comparisonCategory === 'DIVERGENCIA_REAL') totalRealDivergences++;
      } else if (c.comparisonCategory === 'OPORTUNIDADE_ESTRATEGICA') {
        totalExclusiveNewEngine++;
      } else if (c.comparisonCategory === 'SEM_CORRESPONDENCIA') {
        totalPendingAssociations++;
      }

      if (c.newEngineClassification === 'PRODUZIR') counts.producirCount++;
      else if (c.newEngineClassification === 'MONITORAR') counts.monitorarCount++;
      else if (c.newEngineClassification === 'ATUALIZAR') counts.atualizarCount++;
      else if (c.newEngineClassification === 'REVISAR') counts.revisarCount++;
      else if (c.newEngineClassification === 'REJEITAR') counts.rejeitarCount++;
    }

    const executionTimeMs = Date.now() - startedAt;

    const rawReport = {
      engineVersion: SHADOW_ENGINE_VERSION,
      referenceDate: refIso,
      shadowMode: true,
      readOnly: true,
      inventorySummary: dryRunResult.inventorySummary || {
        totalArticles: inventory?.articles?.length || 0,
        totalProducts: inventory?.products?.length || 0,
      },
      currentPlannerSnapshot: currentPlan
        ? {
            intent: currentPlan.intent,
            primaryKeyword: currentPlan.primary_keyword,
            wordCount: currentPlan.word_count,
            sectionsCount: Array.isArray(currentPlan.sections) ? currentPlan.sections.length : 0,
          }
        : null,
      metrics: {
        totalEvaluated: comparisons.length,
        totalStrategicOpportunities: dryRunResult.opportunities.length,
        totalComparableDecisions,
        totalMatches,
        totalRealDivergences,
        totalExclusiveNewEngine,
        totalPendingAssociations,
        ...counts,
        evaluationErrors,
        executionTimeMs,
      },
      highlights: {
        prioritizedByNewEngine: comparisons.filter(c => c.newEngineClassification === 'PRODUZIR').map(c => c.opportunityId),
        rejectedByNewEngine: comparisons.filter(c => c.newEngineClassification === 'REJEITAR').map(c => c.opportunityId),
        requiresHumanReview: comparisons.filter(c => c.publicationReadiness?.requiresHumanReview).map(c => c.opportunityId),
      },
      comparisons,
      sideEffects: {
        currentPlanModified: false,
        articlesModified: false,
        articlesPublished: false,
        catalogWritten: false,
        externalApisCalled: false,
        paidAiCalled: false,
      },
    };

    const sanitizedReport = sanitizeShadowPayload(rawReport);
    const textSummary = formatShadowReportSummary(sanitizedReport);

    let persistedPath = null;
    let historyPath = null;
    if (persistReport) {
      try {
        const targetDir = reportDir || path.join(rootDir, 'reports', 'shadow');
        if (typeof reportWriter === 'function') {
          persistedPath = reportWriter({ targetDir, report: sanitizedReport, textSummary });
        } else {
          fs.mkdirSync(targetDir, { recursive: true });
          const jsonPath = path.join(targetDir, 'editorial-shadow-latest.json');
          const txtPath = path.join(targetDir, 'editorial-shadow-latest.txt');
          fs.writeFileSync(jsonPath, JSON.stringify(sanitizedReport, null, 2), 'utf8');
          fs.writeFileSync(txtPath, textSummary, 'utf8');
          persistedPath = jsonPath;

          if (preserveHistory) {
            const safeStamp = refIso.slice(0, 10);
            const histFile = path.join(targetDir, `editorial-shadow-${safeStamp}-${Date.now()}.json`);
            fs.writeFileSync(histFile, JSON.stringify(sanitizedReport, null, 2), 'utf8');
            historyPath = histFile;
          }
        }
      } catch {
        evaluationErrors++;
        sanitizedReport.metrics.evaluationErrors = evaluationErrors;
      }
    }

    return {
      executed: true,
      persistedPath,
      historyPath,
      report: sanitizedReport,
      textSummary,
    };
  } catch (err) {
    return {
      executed: false,
      error: err?.message || 'Erro desconhecido no motor sombra',
      engineVersion: SHADOW_ENGINE_VERSION,
      referenceDate: refIso,
    };
  } finally {
    activeShadowExecution = false;
  }
}
