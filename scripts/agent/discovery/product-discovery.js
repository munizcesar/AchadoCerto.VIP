/**
 * product-discovery.js — Descoberta e Seleção Editorial Independente de Marketplace (Dry-Run)
 * AchadoCerto.VIP — Etapa 4B.17
 *
 * Responsabilidades:
 *  - Receber palavras-chave e consultar conectores registrados em modo dry-run.
 *  - Deduplicar candidatos entre consultas e contra inventário/acervo existente.
 *  - Separar produtos completos de acessórios/peças de reposição.
 *  - Pontuar candidatos por critérios editoriais (SEM comissão, SEM preço).
 *  - Nunca afirmar tendência/popularidade apenas pela presença em API de marketplace.
 *  - Garantir que pautas informativas sem produto não sejam bloqueadas.
 */

import { discoverAcrossConnectors, defaultConnectorRegistry } from '../connectors/connector-registry.js';
import { findForbiddenCommercialFields } from '../connectors/connector-contract.js';

function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Calcula correspondência lexical entre a palavra-chave buscada e o título do produto.
 * @param {string} keyword
 * @param {string} title
 * @returns {number} Fração de 0 a 1
 */
export function computeKeywordMatchRatio(keyword, title) {
  const kwTokens = normalizeText(keyword).split(' ').filter(t => t.length >= 2);
  if (kwTokens.length === 0) return 0;
  const titleNorm = normalizeText(title);
  const titleTokens = new Set(titleNorm.split(' ').filter(Boolean));

  let matched = 0;
  for (const token of kwTokens) {
    if (titleTokens.has(token) || titleNorm.includes(token)) {
      matched++;
    }
  }
  return matched / kwTokens.length;
}

/**
 * Verifica se o candidato já existe no catálogo ou acervo informado.
 * @param {object} candidate
 * @param {Array<{ candidateId?: string, marketplace?: string, primaryId?: string, title?: string }>} existingInventory
 */
export function checkCandidateDuplicity(candidate, existingInventory = []) {
  if (!Array.isArray(existingInventory) || existingInventory.length === 0) {
    return { isDuplicate: false, reason: null };
  }

  const candTitleNorm = normalizeText(candidate.title);

  for (const item of existingInventory) {
    if (item?.candidateId && item.candidateId === candidate.candidateId) {
      return { isDuplicate: true, reason: `ID já existente no acervo (${candidate.candidateId})` };
    }
    if (
      item?.marketplace === candidate.marketplace &&
      item?.primaryId &&
      String(item.primaryId) === String(candidate.externalIds?.primaryId)
    ) {
      return {
        isDuplicate: true,
        reason: `Identificador ${candidate.marketplace}:${candidate.externalIds?.primaryId} já cadastrado`,
      };
    }
    const itemTitleNorm = normalizeText(item?.title || item?.officialName || '');
    if (itemTitleNorm && candTitleNorm && itemTitleNorm === candTitleNorm) {
      return { isDuplicate: true, reason: 'Título normalizado idêntico ao de item existente' };
    }
  }

  return { isDuplicate: false, reason: null };
}

/**
 * Constrói o estado explícito de validação do candidato sem converter
 * ausência de informação em confirmação positiva.
 *
 * @param {object} candidate
 */
export function buildValidationState(candidate) {
  const hasModel = Boolean(candidate.declaredIdentity?.declaredModel);
  const hasVoltage = Boolean(candidate.declaredIdentity?.declaredVoltage);
  const specsVerified = candidate.provenance?.manufacturerSpecsVerified === true;
  const imageMatchVerified = candidate.media?.matchVerified === true;
  const imageLicenseVerified = candidate.media?.licenseVerified === true;
  const officialStoreVerified = candidate.provenance?.sellerDeclared?.isOfficialStoreVerified === true;
  const linksValid = Boolean(candidate.links?.validated && candidate.links?.affiliateUrl);

  const checks = {
    productIdentity: specsVerified && hasModel
      ? 'verified'
      : (hasModel ? 'seller_declared_only' : 'incomplete'),
    variantAndVoltage: hasVoltage
      ? (specsVerified ? 'verified' : 'seller_declared_only')
      : 'missing',
    manufacturerSpecs: specsVerified ? 'verified' : 'pending',
    imageProductMatch: imageMatchVerified ? 'verified' : 'pending',
    storeStatus: officialStoreVerified ? 'official_verified' : 'unverified',
    imageLicense: imageLicenseVerified ? 'verified' : 'unverified',
    linksValidation: linksValid ? 'valid' : 'invalid',
  };

  const pendingChecks = [];
  const blockingReasons = [];

  if (!hasModel) {
    pendingChecks.push('product_model_missing');
    blockingReasons.push('Modelo exato do produto não identificado');
  } else if (!specsVerified) {
    pendingChecks.push('product_identity_unverified');
    blockingReasons.push('Identidade do produto declarada apenas pelo vendedor');
  }

  if (!hasVoltage) {
    pendingChecks.push('voltage_missing');
    blockingReasons.push('Voltagem/variante não informada');
  } else if (!specsVerified) {
    pendingChecks.push('voltage_seller_declared_only');
  }

  if (!specsVerified) {
    pendingChecks.push('manufacturer_specs_pending');
    blockingReasons.push('Especificações oficiais do fabricante ainda não confirmadas');
  }

  if (!imageMatchVerified) {
    pendingChecks.push('image_match_pending');
    blockingReasons.push('Correspondência visual entre imagem e variante não verificada');
  }

  if (!imageLicenseVerified) {
    pendingChecks.push('image_license_unverified');
    blockingReasons.push('Autorização de uso da imagem não confirmada');
  }

  if (!officialStoreVerified) {
    pendingChecks.push('store_status_unverified');
  }

  if (!linksValid) {
    pendingChecks.push('links_invalid');
    blockingReasons.push(candidate.links?.validationError || 'Link de afiliado inválido ou ausente');
  }

  const readyForPublication = blockingReasons.length === 0;

  return {
    checks,
    pendingChecks,
    blockingReasons,
    readyForPublication,
    publicationGate: readyForPublication ? 'LIBERADO' : 'BLOQUEADO_POR_VALIDACAO',
    summaryStatus: readyForPublication ? 'VALIDACAO_COMPLETA' : 'PENDENCIAS_DE_VALIDACAO',
  };
}

/**
 * Avalia um candidato de produto separando:
 *  A. `opportunityScore` (0-100): potencial editorial (sem comissão/preço).
 *  B. `validationState`: estado de validação documental, variante, imagem e loja.
 *  C. `decision`: PRODUZIR | MONITORAR | REJEITAR.
 *
 * @param {object} candidate
 * @param {{ keyword?: string, existingInventory?: Array, minScore?: number }} [context]
 */
export function evaluateEditorialCandidate(candidate, context = {}) {
  const keyword = context.keyword || candidate.matchedKeyword || '';
  const minScore = typeof context.minScore === 'number' ? context.minScore : 70;
  const reasons = [];
  const validationState = buildValidationState(candidate);

  // Trava 1: nenhum campo comercial proibido pode existir no candidato
  const forbidden = findForbiddenCommercialFields(candidate);
  if (forbidden.length > 0) {
    return {
      decision: 'REJEITAR',
      rejectionCategory: 'DADOS_COMERCIAIS_PROIBIDOS',
      opportunityScore: 0,
      opportunityBreakdown: {},
      validationState,
      reasons: [`Campos comerciais proibidos detectados: ${forbidden.join(', ')}`],
      trendProven: false,
      signalClassification: 'produto_encontrado',
    };
  }

  // Trava 2: link válido e dados mínimos obrigatórios
  if (!candidate.links?.validated || !candidate.links?.affiliateUrl) {
    return {
      decision: 'REJEITAR',
      rejectionCategory: 'LINK_INVALIDO',
      opportunityScore: 0,
      opportunityBreakdown: {},
      validationState,
      reasons: [candidate.links?.validationError || 'Link de afiliado inválido ou ausente'],
      trendProven: false,
      signalClassification: 'produto_encontrado',
    };
  }

  // Trava 3: acessório ou peça de reposição é separado e rejeitado da pauta principal
  if (candidate.editorialClassification?.isAccessoryOrPart) {
    return {
      decision: 'REJEITAR',
      rejectionCategory: 'ACESSORIO_FORA_DA_PAUTA',
      isAccessoryOrPart: true,
      opportunityScore: 0,
      opportunityBreakdown: {},
      validationState,
      reasons: [candidate.editorialClassification.reason || 'Classificado como acessório ou peça'],
      trendProven: false,
      signalClassification: 'produto_encontrado',
    };
  }

  // Trava 4: duplicidade no catálogo/acervo
  const dup = checkCandidateDuplicity(candidate, context.existingInventory || []);
  if (dup.isDuplicate) {
    return {
      decision: 'REJEITAR',
      rejectionCategory: 'DUPLICADO',
      opportunityScore: 0,
      opportunityBreakdown: {},
      validationState,
      reasons: [dup.reason],
      trendProven: false,
      signalClassification: 'produto_encontrado',
    };
  }

  // A. Score de oportunidade editorial (0-100) — independente do status de validação
  const matchRatio = computeKeywordMatchRatio(keyword, candidate.title);
  const keywordMatch = Math.round(matchRatio * 25); // 0..25

  const hasModel = Boolean(candidate.declaredIdentity?.declaredModel);
  const hasCapacityOrPower = Boolean(candidate.declaredIdentity?.declaredCapacityOrPower);
  const hasVoltage = Boolean(candidate.declaredIdentity?.declaredVoltage);
  const identityClarity = (hasModel ? 15 : 5) + ((hasVoltage || hasCapacityOrPower) ? 5 : 0); // 5..20

  const contentUtilityPotential = matchRatio >= 0.5 && hasModel ? 20 : (matchRatio >= 0.5 ? 12 : 6); // 6..20
  const verifiableSpecsPotential = hasModel ? 20 : 5; // 5..20
  const editorialDifferentiation = hasModel && hasCapacityOrPower ? 15 : (hasModel ? 10 : 5); // 5..15

  const opportunityScore =
    keywordMatch +
    identityClarity +
    contentUtilityPotential +
    verifiableSpecsPotential +
    editorialDifferentiation;

  if (matchRatio < 0.5) reasons.push('Baixa correspondência entre palavra-chave e título');
  if (!hasModel) reasons.push('Modelo exato não identificado no título para validação documental');
  if (!hasVoltage) reasons.push('Voltagem/variante não declarada no título');

  let decision = 'MONITORAR';
  let rejectionCategory = null;

  if (opportunityScore < 50) {
    decision = 'REJEITAR';
    rejectionCategory = 'BAIXA_UTILIDADE_EDITORIAL';
  } else if (opportunityScore >= minScore && matchRatio >= 0.5 && hasModel) {
    decision = 'PRODUZIR';
  }

  return {
    decision,
    rejectionCategory,
    opportunityScore,
    opportunityBreakdown: {
      keywordMatch,
      identityClarity,
      contentUtilityPotential,
      verifiableSpecsPotential,
      editorialDifferentiation,
    },
    validationState,
    reasons,
    // Regra obrigatória: retorno de API de marketplace jamais comprova tendência
    trendProven: false,
    signalClassification: 'produto_encontrado',
  };
}

/**
 * Avalia uma pauta informativa de forma independente da existência de produto afiliado.
 * Garante que artigos evergreen educativos nunca sejam bloqueados por falta de produto.
 *
 * @param {{ topic: string, intent?: string, hasVerifiableSources?: boolean }} topicBrief
 */
export function evaluateInformationalTopicReadiness(topicBrief = {}) {
  const topic = typeof topicBrief.topic === 'string' ? topicBrief.topic.trim() : '';
  const hasVerifiableSources = Boolean(topicBrief.hasVerifiableSources);

  if (!topic) {
    return { ready: false, requiresAffiliateProduct: false, reason: 'Tema informativo vazio' };
  }
  if (!hasVerifiableSources) {
    return {
      ready: false,
      requiresAffiliateProduct: false,
      reason: 'Pauta informativa aguarda fontes técnicas verificáveis',
    };
  }
  return {
    ready: true,
    requiresAffiliateProduct: false,
    reason: 'Pauta informativa apta sem dependência de produto afiliado',
  };
}

/**
 * Executa o fluxo completo de descoberta e seleção em modo DRY-RUN.
 * Não gera artigos, não baixa imagens, não grava catálogo e não publica.
 *
 * @param {object} params
 * @param {string[]} params.keywords
 * @param {Array<object>} [params.connectors]
 * @param {Record<string, object>} [params.perConnectorOptions]
 * @param {Array<object>} [params.existingInventory]
 * @param {number} [params.limitPerKeyword]
 * @param {number} [params.minScore]
 */
export async function runProductDiscoveryDryRun({
  keywords = [],
  connectors = defaultConnectorRegistry.list(),
  perConnectorOptions = {},
  existingInventory = [],
  limitPerKeyword = 10,
  minScore = 70,
} = {}) {
  const executedAt = new Date().toISOString();

  const discovery = await discoverAcrossConnectors({
    keywords,
    connectors,
    perConnectorOptions,
    limitPerKeyword,
  });

  // Deduplicação entre múltiplas palavras-chave na mesma rodada
  const seenCandidateIds = new Set();
  const uniqueCandidates = [];
  const crossQueryDuplicates = [];

  for (const cand of discovery.candidates) {
    if (seenCandidateIds.has(cand.candidateId)) {
      crossQueryDuplicates.push({
        candidateId: cand.candidateId,
        keyword: cand.matchedKeyword,
        reason: 'Duplicidade entre consultas na mesma rodada dry-run',
      });
      continue;
    }
    seenCandidateIds.add(cand.candidateId);
    uniqueCandidates.push(cand);
  }

  const selected = [];
  const monitored = [];
  const accessoriesSeparated = [];
  const rejected = [...discovery.rejectedRecords, ...crossQueryDuplicates];

  for (const cand of uniqueCandidates) {
    const evaluation = evaluateEditorialCandidate(cand, {
      keyword: cand.matchedKeyword,
      existingInventory,
      minScore,
    });

    const entry = { candidate: cand, evaluation };

    if (evaluation.isAccessoryOrPart) {
      accessoriesSeparated.push(entry);
      rejected.push({
        candidateId: cand.candidateId,
        marketplace: cand.marketplace,
        keyword: cand.matchedKeyword,
        rejectionCategory: evaluation.rejectionCategory,
        reason: evaluation.reasons.join('; '),
      });
    } else if (evaluation.decision === 'PRODUZIR') {
      selected.push(entry);
    } else if (evaluation.decision === 'MONITORAR') {
      monitored.push(entry);
    } else {
      rejected.push({
        candidateId: cand.candidateId,
        marketplace: cand.marketplace,
        keyword: cand.matchedKeyword,
        rejectionCategory: evaluation.rejectionCategory || 'REJEITADO',
        reason: evaluation.reasons.join('; '),
      });
    }
  }

  selected.sort((a, b) => b.evaluation.opportunityScore - a.evaluation.opportunityScore);

  return {
    mode: 'dry-run',
    sideEffects: {
      articlesGenerated: false,
      imagesDownloaded: false,
      catalogWritten: false,
      published: false,
    },
    executedAt,
    keywords: discovery.keywords,
    connectorsQueried: discovery.connectorsQueried,
    queriesExecuted: discovery.queriesExecuted,
    connectorErrors: discovery.connectorErrors,
    summary: {
      totalRawCandidates: discovery.candidates.length,
      uniqueCandidates: uniqueCandidates.length,
      selectedCount: selected.length,
      monitoredCount: monitored.length,
      accessoriesSeparatedCount: accessoriesSeparated.length,
      rejectedCount: rejected.length,
    },
    selected,
    monitored,
    accessoriesSeparated,
    rejected,
  };
}
