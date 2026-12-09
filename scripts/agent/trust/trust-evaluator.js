/**
 * trust-evaluator.js — Avaliador Isolado do Núcleo de Confiança Endurecido
 * AchadoCerto.VIP — Etapa 4B.22.2
 *
 * Responsabilidade:
 *  - Orquestrar validação do manifesto Ed25519, estado anti-rollback, aprovação granular,
 *    procedência estrita de URL (HTTPS, sem credenciais/portas/redirecionamentos não autorizados),
 *    localização real de trechos, bloqueio de contradições e imutabilidade da decisão.
 *  - Manter `authenticity: false`, `issuerAuthenticated: false` e `humanReviewAuthenticated: false`
 *    enquanto não existirem mecanismos independentes de autenticação.
 */

import crypto from 'crypto';
import {
  normalizeDomain,
  validateClaimRecord,
  validateDocumentRecord,
  validateEvidenceRecord,
  validateStrictHttpsUrl,
  validateTrustDecision,
} from './schemas.js';
import {
  resolveGranularDocumentApproval,
  verifyManifest,
} from './registry-verifier.js';

function normalizeToken(val) {
  return String(val || '').trim().toLowerCase().replace(/[\s-]+/g, '');
}

function normalizeTextForExcerpt(text) {
  return String(text || '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
}

function deepCloneAndFreeze(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    const clonedArr = value.map(item => deepCloneAndFreeze(item));
    return Object.freeze(clonedArr);
  }
  const clonedObj = {};
  for (const [k, v] of Object.entries(value)) {
    clonedObj[k] = deepCloneAndFreeze(v);
  }
  return Object.freeze(clonedObj);
}

function verifyExcerptLocation(ev, { documentContent = null, documentPages = null } = {}) {
  const targetExcerpt = normalizeTextForExcerpt(ev.literalExcerpt);
  if (!targetExcerpt) {
    return { status: 'EXCERPT_NOT_LOCATED', located: false, rejected: true, reason: 'Trecho literal vazio' };
  }

  if (Array.isArray(documentPages)) {
    if (!Number.isInteger(ev.page)) {
      return {
        status: 'EXCERPT_PAGE_MISSING',
        located: false,
        rejected: true,
        reason: `Evidência "${ev.evidenceId}" sem número de página para confronto paginado`,
      };
    }
    const pageObj = documentPages.find((p, idx) =>
      (typeof p === 'object' && p !== null && p.page === ev.page) || (typeof p === 'string' && idx + 1 === ev.page)
    );
    if (!pageObj) {
      return {
        status: 'EXCERPT_PAGE_MISSING',
        located: false,
        rejected: true,
        reason: `Página ${ev.page} declarada em "${ev.evidenceId}" não existe no documento`,
      };
    }
    const pageText = typeof pageObj === 'string' ? pageObj : pageObj.text;
    const pageSection = typeof pageObj === 'object' && pageObj !== null ? pageObj.section : null;
    if (pageSection && normalizeTextForExcerpt(pageSection) !== normalizeTextForExcerpt(ev.section)) {
      return {
        status: 'EXCERPT_NOT_LOCATED',
        located: false,
        rejected: true,
        reason: `Seção declarada "${ev.section}" diverge da seção real "${pageSection}" na página ${ev.page}`,
      };
    }
    if (!normalizeTextForExcerpt(pageText).includes(targetExcerpt)) {
      return {
        status: 'EXCERPT_NOT_LOCATED',
        located: false,
        rejected: true,
        reason: `Trecho literal de "${ev.evidenceId}" não localizado na página ${ev.page}`,
      };
    }
    return { status: 'excerptLocated', located: true, rejected: false };
  }

  if (typeof documentContent === 'string' && documentContent.trim().length > 0) {
    if (!normalizeTextForExcerpt(documentContent).includes(targetExcerpt)) {
      return {
        status: 'EXCERPT_NOT_LOCATED',
        located: false,
        rejected: true,
        reason: `Trecho literal de "${ev.evidenceId}" não encontrado no conteúdo documental`,
      };
    }
    return { status: 'excerptLocated', located: true, rejected: false };
  }

  return {
    status: 'excerptUnverified',
    located: false,
    rejected: false,
    reason: `Texto documental indisponível para confirmar localização de "${ev.evidenceId}"`,
  };
}

/**
 * Avalia atualidade com política configurável por categoria documental.
 * Ausência de data ou comprovação de vigência resulta em UNKNOWN / PENDING_VERIFICATION.
 */
export function evaluateConfigurableFreshness(doc, entry, {
  referenceDate = new Date(),
  policyOverrides = {},
} = {}) {
  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const policy = {
    ...(entry?.freshnessPolicy || {}),
    ...(entry?.freshnessPolicy?.category ? (policyOverrides[entry.freshnessPolicy.category] || {}) : {}),
  };

  if (policy.requiresNormativeVigency) {
    const ev = doc?.stillValidEvidence;
    if (!ev || !ev.issuer || !ev.normId || !ev.verifiedAt) {
      return { status: 'PENDING_VERIFICATION', reason: 'Norma sem comprovação de vigência atual' };
    }
    const verifiedAt = new Date(ev.verifiedAt);
    if (Number.isNaN(verifiedAt.getTime()) || verifiedAt.getTime() > refDate.getTime()) {
      return { status: 'UNKNOWN', reason: 'Data de vigência normativa inválida ou futura' };
    }
    return { status: 'CURRENT', reason: 'Vigência normativa documentada' };
  }

  if (!doc?.publishedAt) {
    return { status: 'UNKNOWN', reason: 'Data de publicação ausente; validade não presumida' };
  }

  const pubDate = new Date(doc.publishedAt);
  if (Number.isNaN(pubDate.getTime()) || pubDate.getTime() > refDate.getTime()) {
    return { status: 'UNKNOWN', reason: 'Data de publicação inválida ou no futuro' };
  }

  if (policy.maxAgeDays === undefined || policy.maxAgeDays === null) {
    return { status: 'PENDING_VERIFICATION', reason: 'Política de validade sem maxAgeDays configurado' };
  }

  const ageDays = Math.floor((refDate.getTime() - pubDate.getTime()) / 86400000);
  if (ageDays > policy.maxAgeDays) {
    return { status: 'STALE', reason: `Documento com ${ageDays} dias excede maxAgeDays (${policy.maxAgeDays})` };
  }

  return { status: 'CURRENT', reason: 'Documento dentro da janela configurada' };
}

/**
 * Executa a avaliação isolada de confiança para um documento, suas evidências e afirmações.
 */
export const PAGES_SERIALIZATION_FORMAT_VERSION = 'pages-v1';

export function serializePagesForHash(documentPages) {
  if (!Array.isArray(documentPages) || documentPages.length === 0) {
    throw new Error('documentPages deve ser um array não vazio');
  }
  const normalizedRows = documentPages.map((p, idx) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      throw new Error(`documentPages[${idx}] deve ser objeto { page, section, text }`);
    }
    if (!Number.isInteger(p.page) || p.page < 1) {
      throw new Error(`documentPages[${idx}].page deve ser inteiro >= 1`);
    }
    if (typeof p.section !== 'string' || p.section.trim().length === 0) {
      throw new Error(`documentPages[${idx}].section deve ser string não vazia`);
    }
    if (typeof p.text !== 'string') {
      throw new Error(`documentPages[${idx}].text deve ser string`);
    }
    return [
      p.page,
      p.section.normalize('NFC'),
      p.text.normalize('NFC'),
    ];
  });
  return JSON.stringify([PAGES_SERIALIZATION_FORMAT_VERSION, normalizedRows]);
}

function verifyContentCryptographicBinding({
  document,
  entry,
  documentBytes = null,
  documentContent = null,
  documentPages = null,
}) {
  const docSha = String(document.sha256 || '').trim().toLowerCase();
  const approvedTextSha = entry.extractedTextSha256
    ? String(entry.extractedTextSha256).trim().toLowerCase()
    : null;

  let verifiedContent = null;
  let verifiedPages = null;
  let contentHashVerified = false;

  if (documentBytes !== undefined && documentBytes !== null) {
    const buf = Buffer.isBuffer(documentBytes)
      ? documentBytes
      : Buffer.from(String(documentBytes), 'utf8');
    const computedBytesSha = crypto.createHash('sha256').update(buf).digest('hex');
    if (computedBytesSha !== docSha) {
      return {
        ok: false,
        code: 'DOCUMENT_BYTES_HASH_MISMATCH',
        reason: 'SHA-256 dos bytes reais do documento diverge de DocumentRecord.sha256',
      };
    }
    contentHashVerified = true;
    verifiedContent = buf.toString('utf8');
  }

  if (documentPages !== undefined && documentPages !== null) {
    if (!Array.isArray(documentPages)) {
      return { ok: false, code: 'CONTENT_INVALID', reason: 'documentPages deve ser um array' };
    }
    if (!approvedTextSha) {
      return {
        ok: false,
        code: 'CONTENT_HASH_UNVERIFIED',
        reason: 'documentPages fornecido pelo chamador sem extractedTextSha256 aprovado no manifesto',
      };
    }
    if (entry.extractionFormatVersion && entry.extractionFormatVersion !== PAGES_SERIALIZATION_FORMAT_VERSION) {
      return {
        ok: false,
        code: 'EXTRACTION_FORMAT_VERSION_MISMATCH',
        reason: `Versão do formato de extração incompatível (${entry.extractionFormatVersion} vs ${PAGES_SERIALIZATION_FORMAT_VERSION})`,
      };
    }
    let serializedPages;
    try {
      serializedPages = serializePagesForHash(documentPages);
    } catch (err) {
      return {
        ok: false,
        code: 'PAGES_STRUCTURE_INVALID',
        reason: err.message,
      };
    }
    const pagesTextSha = crypto.createHash('sha256').update(serializedPages, 'utf8').digest('hex');
    if (pagesTextSha !== approvedTextSha) {
      return {
        ok: false,
        code: 'CONTENT_HASH_MISMATCH',
        reason: 'SHA-256 de documentPages (page, section, text) diverge de RegistryEntry.extractedTextSha256',
      };
    }
    contentHashVerified = true;
    verifiedPages = documentPages;
  }

  if (documentContent !== undefined && documentContent !== null) {
    if (typeof documentContent !== 'string') {
      return { ok: false, code: 'CONTENT_INVALID', reason: 'documentContent deve ser string' };
    }
    if (verifiedContent !== null) {
      if (documentContent !== verifiedContent) {
        if (!approvedTextSha) {
          return {
            ok: false,
            code: 'CONTENT_HASH_UNVERIFIED',
            reason: 'documentContent difere dos bytes originais sem extractedTextSha256 aprovado no manifesto',
          };
        }
        const textSha = crypto.createHash('sha256').update(documentContent, 'utf8').digest('hex');
        if (textSha !== approvedTextSha) {
          return {
            ok: false,
            code: 'CONTENT_HASH_MISMATCH',
            reason: 'SHA-256 do texto extraído diverge de RegistryEntry.extractedTextSha256',
          };
        }
      }
      verifiedContent = documentContent;
    } else {
      if (!approvedTextSha) {
        return {
          ok: false,
          code: 'CONTENT_HASH_UNVERIFIED',
          reason: 'documentContent fornecido pelo chamador sem documentBytes nem extractedTextSha256 aprovado no manifesto',
        };
      }
      const textSha = crypto.createHash('sha256').update(documentContent, 'utf8').digest('hex');
      if (textSha !== approvedTextSha) {
        return {
          ok: false,
          code: 'CONTENT_HASH_MISMATCH',
          reason: 'SHA-256 do texto extraído diverge de RegistryEntry.extractedTextSha256',
        };
      }
      contentHashVerified = true;
      verifiedContent = documentContent;
    }
  }

  return {
    ok: true,
    contentHashVerified,
    verifiedContent,
    verifiedPages,
  };
}

export function evaluateIsolatedTrust({
  manifest,
  document,
  documentBytes = null,
  documentContent = null,
  documentPages = null,
  evidences = [],
  claims = [],
  targetModelOrNorm = null,
  publicKeys = [],
  rollbackStatePath,
  revokedKeyIds = [],
  referenceDate = new Date(),
  policyOverrides = {},
} = {}) {
  const decidedAt = (referenceDate instanceof Date ? referenceDate : new Date(referenceDate)).toISOString();
  const docId = document?.documentId || 'unknown-doc';
  const buildFailure = (code, reasons, evidenceQuality = 'INVALIDA') => {
    const decision = deepCloneAndFreeze({
      decisionId: `td-${docId}-${Date.now()}`,
      documentId: docId,
      originStates: {
        originObserved: document?.originObserved?.domain || null,
        originApproved: document?.originApproved || null,
        issuerAuthenticated: false,
      },
      dimensions: {
        identification: false,
        documentIntegrity: false,
        contentHashVerified: false,
        provenance: false,
        authenticity: false,
        excerptLocated: false,
        humanReviewAuthenticated: false,
        freshness: 'UNKNOWN',
        editorialSupport: false,
      },
      evidenceQuality,
      allowedStage: 'BLOCKED',
      decidedAt,
      code,
      reasons: [...reasons],
    });
    return { ok: false, code, reasons: [...reasons], decision };
  };

  const manifestCheck = verifyManifest(manifest, { publicKeys, rollbackStatePath, revokedKeyIds });
  if (!manifestCheck.valid) {
    return buildFailure(manifestCheck.code, manifestCheck.errors);
  }

  const docCheck = validateDocumentRecord(document);
  if (!docCheck.valid) {
    return buildFailure(docCheck.code, docCheck.errors);
  }

  const approval = resolveGranularDocumentApproval(manifest, document);
  if (!approval.approved) {
    return buildFailure(approval.code, [approval.reason]);
  }
  const entry = approval.entry;

  const allowedHosts = Array.isArray(entry.allowedHosts) && entry.allowedHosts.length > 0
    ? entry.allowedHosts.map(h => normalizeDomain(h)).filter(Boolean)
    : [normalizeDomain(entry.originApproved)].filter(Boolean);

  const limitations = [];
  let provenanceConfirmed = false;
  let observedHost = null;

  if (document.originObserved) {
    if (!document.originObserved.url) {
      return buildFailure('URL_INVALIDA', ['originObserved.url obrigatório quando originObserved é informado']);
    }
    const urlCheck = validateStrictHttpsUrl(document.originObserved.url, allowedHosts);
    if (!urlCheck.valid) {
      return buildFailure(urlCheck.code, [urlCheck.reason]);
    }
    observedHost = urlCheck.host;
    const declaredObservedDomain = normalizeDomain(document.originObserved.domain);
    if (declaredObservedDomain && declaredObservedDomain !== observedHost) {
      return buildFailure('ORIGIN_DOMAIN_URL_MISMATCH', [
        `Domínio informado (${declaredObservedDomain}) diverge do host real da URL (${observedHost})`,
      ]);
    }

    if (Array.isArray(document.originObserved.redirectChain)) {
      for (const hopUrl of document.originObserved.redirectChain) {
        const hopCheck = validateStrictHttpsUrl(hopUrl, allowedHosts);
        if (!hopCheck.valid) {
          return buildFailure('REDIRECT_TO_UNAUTHORIZED_HOST', [
            `Redirecionamento para host/URL não autorizado (${hopUrl}): ${hopCheck.reason}`,
          ]);
        }
      }
    } else {
      limitations.push('Cadeia de redirecionamento não fornecida; host final após redirecionamentos não verificado');
    }

    provenanceConfirmed = true;
  }

  if (document.issuerAuthenticated === true || entry.issuerAuthenticated === true) {
    return buildFailure('EXTERNAL_ISSUER_AUTH_UNAVAILABLE', [
      'Tentativa de declarar issuerAuthenticated=true sem mecanismo independente de autenticação externa',
    ]);
  }

  if (targetModelOrNorm) {
    const targetNorm = normalizeToken(targetModelOrNorm);
    const covered = entry.coveredModelsOrNorms.some(m => normalizeToken(m) === targetNorm);
    if (!covered) {
      return buildFailure('MODEL_INCOMPATIBLE', [
        `Modelo/norma "${targetModelOrNorm}" não coberto por "${entry.registryEntryId}"`,
      ]);
    }
  }

  const contentBinding = verifyContentCryptographicBinding({
    document,
    entry,
    documentBytes,
    documentContent,
    documentPages,
  });
  if (!contentBinding.ok) {
    return buildFailure(contentBinding.code, [contentBinding.reason]);
  }

  const validEvidences = new Map();
  const evidenceStates = [];
  let allExcerptsLocated = evidences.length > 0 && contentBinding.contentHashVerified;
  let hasDeclaredHumanReview = false;
  let hasAutoOnlyEvidence = false;

  for (const ev of evidences) {
    const evCheck = validateEvidenceRecord(ev);
    if (!evCheck.valid) {
      return buildFailure(evCheck.code, evCheck.errors);
    }
    if (ev.documentId !== document.documentId) {
      return buildFailure('EVIDENCE_DOCUMENT_MISMATCH', [
        `Evidência "${ev.evidenceId}" pertence a outro documento (${ev.documentId})`,
      ]);
    }
    if (ev.documentSha256.toLowerCase() !== document.sha256.toLowerCase()) {
      return buildFailure('EVIDENCE_HASH_MISMATCH', [
        `Evidência "${ev.evidenceId}" vinculada a SHA-256 divergente do documento`,
      ]);
    }

    const locCheck = contentBinding.contentHashVerified
      ? verifyExcerptLocation(ev, {
          documentContent: contentBinding.verifiedContent,
          documentPages: contentBinding.verifiedPages,
        })
      : {
          status: 'excerptUnverified',
          located: false,
          rejected: false,
          reason: `Conteúdo documental sem vínculo criptográfico verificável para "${ev.evidenceId}"`,
        };
    if (locCheck.rejected) {
      return buildFailure(locCheck.status, [locCheck.reason]);
    }
    if (!locCheck.located) {
      allExcerptsLocated = false;
      limitations.push(locCheck.reason);
    }

    if (ev.reviewState === 'human_verified') {
      hasDeclaredHumanReview = true;
    } else if (ev.reviewState === 'unreviewed_auto') {
      hasAutoOnlyEvidence = true;
    }

    evidenceStates.push({
      evidenceId: ev.evidenceId,
      locationStatus: locCheck.status,
      declaredReviewState: ev.reviewState,
      reviewAuthenticated: false,
    });
    validEvidences.set(ev.evidenceId, ev);
  }

  if (hasDeclaredHumanReview) {
    limitations.push('Revisão humana declarada no payload sem mecanismo independente de autenticação; humanReviewAuthenticated permanece false');
  }

  for (const claim of claims) {
    const claimCheck = validateClaimRecord(claim);
    if (!claimCheck.valid) {
      return buildFailure(claimCheck.code, claimCheck.errors);
    }
    if (
      claim.supportState === 'contradicted' ||
      (Array.isArray(claim.contradictedByEvidenceIds) && claim.contradictedByEvidenceIds.length > 0)
    ) {
      return buildFailure(
        'CONTRADICTED',
        [`Afirmação "${claim.claimId}" marcada como contradita ou com evidências contraditórias`],
        'CONTRADICTED'
      );
    }
    if (!entry.allowedClaimDomains.includes(claim.domain)) {
      return buildFailure('CLAIM_OUT_OF_SCOPE', [
        `Afirmação "${claim.claimId}" do domínio "${claim.domain}" fora do escopo permitido (${entry.allowedClaimDomains.join(', ')})`,
      ]);
    }
    if (claim.requiresProof) {
      const matched = claim.evidenceIds.filter(id => validEvidences.has(id));
      if (matched.length === 0) {
        return buildFailure('CLAIM_UNPROVEN', [
          `Afirmação "${claim.claimId}" exige prova mas não possui evidência válida vinculada`,
        ]);
      }
    }
  }

  const freshness = evaluateConfigurableFreshness(document, entry, { referenceDate, policyOverrides });
  const excerptLocated = contentBinding.contentHashVerified && evidences.length > 0 && allExcerptsLocated;
  const editorialSupport = contentBinding.contentHashVerified && (claims.length > 0 || evidences.length > 0) && excerptLocated;
  const humanReviewAuthenticated = false;

  const reasons = [
    ...(freshness.status === 'CURRENT' ? [] : [freshness.reason]),
    ...limitations,
  ];

  const evidenceQuality = (freshness.status === 'CURRENT' && contentBinding.contentHashVerified && excerptLocated)
    ? 'DOCUMENTAL_DISPONIVEL'
    : 'INSUFICIENTE';

  const allowedStage = (freshness.status === 'CURRENT' && contentBinding.contentHashVerified && excerptLocated)
    ? 'BRIEFING_ONLY'
    : 'UNCONFIRMED_EVIDENCE';

  const rawDecision = {
    decisionId: `td-${document.documentId}-${Date.now()}`,
    documentId: document.documentId,
    registryEntryId: entry.registryEntryId,
    originStates: {
      originObserved: observedHost,
      originApproved: normalizeDomain(entry.originApproved),
      issuerAuthenticated: false,
    },
    dimensions: {
      identification: true,
      documentIntegrity: true,
      contentHashVerified: contentBinding.contentHashVerified,
      provenance: provenanceConfirmed,
      authenticity: false,
      excerptLocated,
      humanReviewAuthenticated,
      freshness: freshness.status,
      editorialSupport,
    },
    evidenceReviewSummary: {
      hasDeclaredHumanReview,
      hasAuthenticatedHumanReview: false,
      hasAutoOnlyEvidence,
    },
    evidenceStates,
    evidenceQuality,
    allowedStage,
    decidedAt,
    reasons,
    limitations,
  };

  const decisionCheck = validateTrustDecision(rawDecision);
  if (!decisionCheck.valid) {
    return buildFailure(decisionCheck.code, decisionCheck.errors);
  }

  const frozenDecision = deepCloneAndFreeze(rawDecision);
  return {
    ok: true,
    code: 'TRUST_EVALUATED',
    reasons: frozenDecision.reasons,
    decision: frozenDecision,
  };
}
