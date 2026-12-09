/**
 * source-catalog.js — Modelo e Validadores Endurecidos do Registro Documental de Fontes
 * AchadoCerto.VIP — Etapas 4B.24 / 4B.24.1
 *
 * Responsabilidade:
 *  - Definir categorias de fontes e estados documentais granulares.
 *  - Validar registros de cadastro documental (Identificação, Origem/Proveniência,
 *    Integridade, Escopo e Evidências) com detecção de colisões NFC/case,
 *    consistência MIME/formato, histórico acíclico e bloqueio recursivo de autenticidade autodeclarada.
 *  - Impedir projeção de documentos revogados como rascunhos elegíveis.
 */

import {
  EXTRACTION_METHODS,
  REVIEW_STATES,
  findForbiddenCommercialFields,
  isNonEmptyString,
  isValidIsoDate,
  isValidSha256,
  normalizeDomain,
  validateRegistryEntry,
  validateStrictHttpsUrl,
} from './schemas.js';
import { PAGES_SERIALIZATION_FORMAT_VERSION } from './trust-evaluator.js';

export const SOURCE_CATEGORIES = new Set([
  'ORGAO_PUBLICO_OFICIAL',
  'FABRICANTE_OFICIAL',
  'MANUAL_TECNICO_OFICIAL',
  'DOCUMENTACAO_REGULATORIA',
  'PUBLICACAO_CIENTIFICA',
  'FONTE_TECNICA_SECUNDARIA',
  'OUTRA_FONTE',
]);

export const DOCUMENT_STATES = new Set([
  'IDENTIFICADO',
  'DOCUMENTO_OBTIDO',
  'INTEGRIDADE_VERIFICADA',
  'ORIGEM_OBSERVADA',
  'ORIGEM_APROVADA',
  'AUTENTICIDADE_NAO_COMPROVADA',
  'REVISÃO_HUMANA_PENDENTE',
  'SUPORTE_EDITORIAL_PENDENTE',
  'REVOGADO',
  'DESATUALIZADO',
]);

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;
const SELF_AUTH_KEYS = new Set(['issuerAuthenticated', 'authenticity', 'authenticityVerified']);
const FORMAT_MIME_MAP = {
  pdf: new Set(['application/pdf']),
  txt: new Set(['text/plain']),
  md: new Set(['text/markdown', 'text/plain']),
  json: new Set(['application/json']),
  html: new Set(['text/html']),
};

function normalizeIdKey(val) {
  return String(val || '').normalize('NFC').trim().toLowerCase();
}

function validateSafeIdentifier(val, fieldName, errors) {
  if (!isNonEmptyString(val)) {
    errors.push(`${fieldName} obrigatório`);
    return;
  }
  if (val.length > 128) {
    errors.push(`${fieldName} excede limite máximo de 128 caracteres`);
  }
  if (CONTROL_CHAR_REGEX.test(val)) {
    errors.push(`${fieldName} contém caracteres de controle inválidos`);
  }
  if (val !== val.trim()) {
    errors.push(`${fieldName} contém espaços inválidos nas extremidades`);
  }
}

function findSelfDeclaredAuthenticity(obj) {
  const found = [];
  const visited = new WeakSet();
  const visit = (node, prefix = '') => {
    if (!node || typeof node !== 'object' || visited.has(node)) return;
    visited.add(node);
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${prefix}[${idx}]`));
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (SELF_AUTH_KEYS.has(k) && v === true) {
        found.push(p);
      }
      if (v && typeof v === 'object') visit(v, p);
    }
  };
  visit(obj);
  return found;
}

function validateIdentification(idObj, errors) {
  if (!idObj || typeof idObj !== 'object' || Array.isArray(idObj)) {
    errors.push('identification obrigatório');
    return;
  }
  validateSafeIdentifier(idObj.sourceId, 'identification.sourceId', errors);
  validateSafeIdentifier(idObj.documentId, 'identification.documentId', errors);
  if (!isNonEmptyString(idObj.title)) errors.push('identification.title obrigatório');
  if (!isNonEmptyString(idObj.documentType)) errors.push('identification.documentType obrigatório');
  if (!SOURCE_CATEGORIES.has(idObj.category)) {
    errors.push(`identification.category inválida (${String(idObj.category)})`);
  }
  if (!isNonEmptyString(idObj.responsibleEntity)) errors.push('identification.responsibleEntity obrigatório');
  validateSafeIdentifier(idObj.version, 'identification.version', errors);
}

function validateOrigin(origin, states, errors) {
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) {
    errors.push('origin obrigatório');
    return;
  }
  const urlCheck = validateStrictHttpsUrl(origin.originalUrl);
  if (!urlCheck.valid) {
    errors.push(`origin.originalUrl inválida: ${urlCheck.reason}`);
  }
  const obsDomain = normalizeDomain(origin.observedDomain);
  if (!obsDomain) {
    errors.push('origin.observedDomain inválido');
  } else if (urlCheck.valid && obsDomain !== urlCheck.host) {
    errors.push(`origin.observedDomain (${obsDomain}) diverge da URL (${urlCheck.host})`);
  }
  if (!isValidIsoDate(origin.consultedAt)) {
    errors.push('origin.consultedAt deve ser data ISO válida');
  } else if (new Date(origin.consultedAt).getTime() > Date.now() + 60000) {
    errors.push('origin.consultedAt não pode estar no futuro');
  }
  if (origin.obtainedAt !== undefined && origin.obtainedAt !== null) {
    if (!isValidIsoDate(origin.obtainedAt)) {
      errors.push('origin.obtainedAt inválido');
    } else if (new Date(origin.obtainedAt).getTime() > Date.now() + 60000) {
      errors.push('origin.obtainedAt não pode estar no futuro');
    } else if (isValidIsoDate(origin.consultedAt) && new Date(origin.obtainedAt).getTime() < new Date(origin.consultedAt).getTime()) {
      errors.push('origin.obtainedAt não pode ser anterior a origin.consultedAt');
    }
  }
  if (!isNonEmptyString(origin.captureMethod)) errors.push('origin.captureMethod obrigatório');
  if (typeof origin.captureCompleted !== 'boolean') {
    errors.push('origin.captureCompleted deve ser booleano');
  } else if (!origin.captureCompleted && Array.isArray(states)) {
    if (states.includes('DOCUMENTO_OBTIDO') || states.includes('INTEGRIDADE_VERIFICADA')) {
      errors.push('captureCompleted=false incompatível com estado DOCUMENTO_OBTIDO ou INTEGRIDADE_VERIFICADA');
    }
  }
  if (!Array.isArray(origin.originHistory)) errors.push('origin.originHistory deve ser array');

  if (Array.isArray(origin.redirectChain)) {
    for (const hop of origin.redirectChain) {
      const hopCheck = validateStrictHttpsUrl(hop);
      if (!hopCheck.valid) {
        errors.push(`origin.redirectChain contém URL inválida (${hop}): ${hopCheck.reason}`);
      }
    }
  }
}

function validateIntegrity(integrity, errors) {
  if (!integrity || typeof integrity !== 'object' || Array.isArray(integrity)) {
    errors.push('integrity obrigatório');
    return;
  }
  if (!isValidSha256(integrity.sha256)) errors.push('integrity.sha256 deve ser SHA-256 hex (64 chars)');
  if (!Number.isInteger(integrity.byteSize) || integrity.byteSize < 1) {
    errors.push('integrity.byteSize deve ser inteiro >= 1');
  }
  if (!isNonEmptyString(integrity.mimeType)) errors.push('integrity.mimeType obrigatório');
  if (!isNonEmptyString(integrity.format)) {
    errors.push('integrity.format obrigatório');
  } else if (isNonEmptyString(integrity.mimeType)) {
    const fmt = integrity.format.trim().toLowerCase();
    const mime = integrity.mimeType.trim().toLowerCase();
    const allowedMimes = FORMAT_MIME_MAP[fmt];
    if (allowedMimes && !allowedMimes.has(mime)) {
      errors.push(`integrity.mimeType (${mime}) incompatível com integrity.format (${fmt})`);
    }
  }
  if (
    integrity.extractedTextSha256 !== undefined &&
    integrity.extractedTextSha256 !== null &&
    !isValidSha256(integrity.extractedTextSha256)
  ) {
    errors.push('integrity.extractedTextSha256 deve ser SHA-256 hex válido');
  }
  if (!isNonEmptyString(integrity.extractionMethodVersion)) {
    errors.push('integrity.extractionMethodVersion obrigatório');
  }
  if (!Array.isArray(integrity.pagesAndSections)) {
    errors.push('integrity.pagesAndSections deve ser array');
  }
}

function validateScope(scope, errors) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
    errors.push('scope obrigatório');
    return;
  }
  if (!Array.isArray(scope.modelsOrNorms) || scope.modelsOrNorms.length === 0) {
    errors.push('scope.modelsOrNorms deve ser array não vazio');
  }
  if (!Array.isArray(scope.editorialCategories) || scope.editorialCategories.length === 0) {
    errors.push('scope.editorialCategories deve ser array não vazio');
  }
  if (!Array.isArray(scope.allowedClaimDomains) || scope.allowedClaimDomains.length === 0) {
    errors.push('scope.allowedClaimDomains deve ser array não vazio');
  }
  if (!Array.isArray(scope.knownLimitations)) {
    errors.push('scope.knownLimitations deve ser array');
  }
}

function validateEvidences(evidences, scope, integrity, errors) {
  if (!Array.isArray(evidences)) {
    errors.push('evidences deve ser array');
    return;
  }
  const allowedDomains = new Set(Array.isArray(scope?.allowedClaimDomains) ? scope.allowedClaimDomains : []);
  const registeredPages = Array.isArray(integrity?.pagesAndSections) ? integrity.pagesAndSections : [];

  for (let i = 0; i < evidences.length; i++) {
    const ev = evidences[i];
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
      errors.push(`evidences[${i}] deve ser objeto`);
      continue;
    }
    if (!isNonEmptyString(ev.exactExcerpt)) errors.push(`evidences[${i}].exactExcerpt obrigatório`);
    if (!Number.isInteger(ev.page) || ev.page < 1) errors.push(`evidences[${i}].page deve ser inteiro >= 1`);
    if (!isNonEmptyString(ev.section)) errors.push(`evidences[${i}].section obrigatório`);
    if (!isNonEmptyString(ev.relatedClaimId)) errors.push(`evidences[${i}].relatedClaimId obrigatório`);

    if (!isNonEmptyString(ev.claimDomain)) {
      errors.push(`evidences[${i}].claimDomain obrigatório`);
    } else if (allowedDomains.size > 0 && !allowedDomains.has(ev.claimDomain)) {
      errors.push(`evidences[${i}].claimDomain (${ev.claimDomain}) fora do escopo permitido`);
    }

    if (registeredPages.length > 0 && Number.isInteger(ev.page) && isNonEmptyString(ev.section)) {
      const pageMatch = registeredPages.some(
        p => p && p.page === ev.page && normalizeIdKey(p.section) === normalizeIdKey(ev.section)
      );
      if (!pageMatch) {
        errors.push(`evidences[${i}]: página/seção (${ev.page}/${ev.section}) não corresponde a integrity.pagesAndSections`);
      }
    }

    if (!EXTRACTION_METHODS.has(ev.extractionMethod)) {
      errors.push(`evidences[${i}].extractionMethod inválido (${String(ev.extractionMethod)})`);
    }
    if (!REVIEW_STATES.has(ev.reviewState)) {
      errors.push(`evidences[${i}].reviewState inválido (${String(ev.reviewState)})`);
    }
    if (ev.reviewState === 'human_verified') {
      if (ev.extractionMethod === 'auto_lexical' || ev.extractionMethod === 'auto_structured') {
        errors.push(`evidences[${i}]: extração automática não pode ter reviewState=human_verified`);
      }
      if (!isNonEmptyString(ev.reviewerId)) {
        errors.push(`evidences[${i}].reviewerId obrigatório apenas quando reviewState=human_verified`);
      }
    } else if (ev.reviewerId !== undefined && ev.reviewerId !== null) {
      errors.push(`evidences[${i}].reviewerId não deve ser preenchido sem revisão efetiva`);
    }
  }
}

function validateVersionHistory(entry, errors) {
  if (!Array.isArray(entry.versionHistory) || entry.versionHistory.length === 0) {
    errors.push('versionHistory deve ser array não vazio preservando histórico de versões');
    return;
  }
  let prevTime = -Infinity;
  let containsCurrentDoc = false;
  const currentDocNorm = normalizeIdKey(entry.identification?.documentId);

  for (let i = 0; i < entry.versionHistory.length; i++) {
    const item = entry.versionHistory[i];
    if (!item || typeof item !== 'object') {
      errors.push(`versionHistory[${i}] deve ser objeto`);
      continue;
    }
    if (!isNonEmptyString(item.version) || !isNonEmptyString(item.documentId) || !isValidIsoDate(item.at)) {
      errors.push(`versionHistory[${i}] deve conter version, documentId e at (ISO)`);
      continue;
    }
    const ts = new Date(item.at).getTime();
    if (ts > Date.now() + 60000) {
      errors.push(`versionHistory[${i}] possui data no futuro`);
    }
    if (ts < prevTime) {
      errors.push(`versionHistory[${i}] possui data retroativa fora de ordem cronológica`);
    }
    prevTime = ts;
    if (normalizeIdKey(item.documentId) === currentDocNorm) {
      containsCurrentDoc = true;
    }
  }

  if (currentDocNorm && !containsCurrentDoc) {
    errors.push('versionHistory deve registrar o documentId atual');
  }
}

/**
 * Valida um registro individual do catálogo documental de fontes.
 */
export function validateSourceCatalogEntry(entry) {
  const errors = [];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { valid: false, code: 'SCHEMA_INVALID', errors: ['Registro documental deve ser um objeto'] };
  }

  const forbiddenCommercial = findForbiddenCommercialFields(entry);
  if (forbiddenCommercial.length > 0) {
    return {
      valid: false,
      code: 'FORBIDDEN_COMMERCIAL_FIELD',
      errors: [`Campos comerciais proibidos detectados: ${forbiddenCommercial.join(', ')}`],
    };
  }

  const selfAuth = findSelfDeclaredAuthenticity(entry);
  if (selfAuth.length > 0) {
    return {
      valid: false,
      code: 'SELF_DECLARED_AUTHENTICITY_BLOCKED',
      errors: [`Autenticidade não pode ser autodeclarada (${selfAuth.join(', ')})`],
    };
  }

  validateIdentification(entry.identification, errors);
  validateOrigin(entry.origin, entry.states, errors);
  validateIntegrity(entry.integrity, errors);
  validateScope(entry.scope, errors);
  validateEvidences(entry.evidences, entry.scope, entry.integrity, errors);
  validateVersionHistory(entry, errors);

  if (!Array.isArray(entry.states) || entry.states.length === 0) {
    errors.push('states deve ser array não vazio de estados documentais');
  } else {
    for (const st of entry.states) {
      if (!DOCUMENT_STATES.has(st)) {
        errors.push(`Estado documental inválido: ${String(st)}`);
      }
    }
    if (!entry.states.includes('AUTENTICIDADE_NAO_COMPROVADA')) {
      errors.push('states deve incluir explicitamente AUTENTICIDADE_NAO_COMPROVADA enquanto não houver prova externa');
    }
    if (entry.states.includes('REVOGADO')) {
      if (!isValidIsoDate(entry.revokedAt) || !isNonEmptyString(entry.revocationReason)) {
        errors.push('revokedAt e revocationReason obrigatórios quando estado inclui REVOGADO');
      }
    }
  }

  return errors.length === 0
    ? { valid: true, code: 'OK', errors: [] }
    : { valid: false, code: 'CATALOG_ENTRY_INVALID', errors };
}

/**
 * Valida o catálogo documental completo (colisões NFC/case, histórico acíclico e revogações).
 */
export function validateSourceCatalog(catalog) {
  const errors = [];
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    return { valid: false, code: 'SCHEMA_INVALID', errors: ['Catálogo documental deve ser um objeto'] };
  }
  if (!isNonEmptyString(catalog.catalogVersion)) errors.push('catalogVersion obrigatório');
  if (!Array.isArray(catalog.entries)) errors.push('entries deve ser array');

  if (Array.isArray(catalog.entries)) {
    const entriesByNormDocId = new Map();
    const seenSourceVersions = new Set();
    const sourceToEntity = new Map();

    for (let i = 0; i < catalog.entries.length; i++) {
      const entry = catalog.entries[i];
      const entryCheck = validateSourceCatalogEntry(entry);
      if (!entryCheck.valid) {
        errors.push(`entries[${i}]: ${entryCheck.errors.join('; ')}`);
        continue;
      }

      const { documentId, sourceId, responsibleEntity, version } = entry.identification;
      const normDocId = normalizeIdKey(documentId);
      const normSourceId = normalizeIdKey(sourceId);
      const normEntity = normalizeIdKey(responsibleEntity);
      const normVersionKey = `${normSourceId}::${normalizeIdKey(version)}`;

      if (entriesByNormDocId.has(normDocId)) {
        errors.push(`entries[${i}]: colisão de documentId (${documentId})`);
      }
      entriesByNormDocId.set(normDocId, entry);

      if (seenSourceVersions.has(normVersionKey)) {
        errors.push(`entries[${i}]: versão duplicada (${version}) para sourceId (${sourceId})`);
      }
      seenSourceVersions.add(normVersionKey);

      const prevEntity = sourceToEntity.get(normSourceId);
      if (prevEntity && prevEntity !== normEntity) {
        errors.push(`entries[${i}]: sourceId (${sourceId}) conflitante entre entidades`);
      }
      sourceToEntity.set(normSourceId, normEntity);
    }

    for (let i = 0; i < catalog.entries.length; i++) {
      const entry = catalog.entries[i];
      if (!entry?.identification?.documentId || !entry.supersedesDocumentId) continue;

      const normDocId = normalizeIdKey(entry.identification.documentId);
      const normSupId = normalizeIdKey(entry.supersedesDocumentId);
      if (normDocId === normSupId) {
        errors.push(`entries[${i}]: auto-substituição circular detectada (${entry.supersedesDocumentId})`);
        continue;
      }
      if (!entriesByNormDocId.has(normSupId)) {
        errors.push(`entries[${i}]: supersedesDocumentId (${entry.supersedesDocumentId}) não encontrado no catálogo`);
        continue;
      }

      // Detecta ciclos na cadeia de substituição
      const visited = new Set([normDocId]);
      let cursor = normSupId;
      while (cursor) {
        if (visited.has(cursor)) {
          errors.push(`entries[${i}]: ciclo detectado no histórico de substituição`);
          break;
        }
        visited.add(cursor);
        const parent = entriesByNormDocId.get(cursor);
        cursor = parent?.supersedesDocumentId ? normalizeIdKey(parent.supersedesDocumentId) : null;
      }
    }
  }

  return errors.length === 0
    ? { valid: true, code: 'OK', errors: [] }
    : { valid: false, code: 'CATALOG_INVALID', errors };
}

/**
 * Projeta um rascunho de `RegistryEntry` (status='pending', issuerAuthenticated=false).
 * Documentos revogados ou desatualizados são bloqueados na projeção.
 */
export function toRegistryEntryDraft(entry) {
  const check = validateSourceCatalogEntry(entry);
  if (!check.valid) {
    return { ok: false, code: check.code, errors: check.errors };
  }

  if (entry.states.includes('REVOGADO')) {
    return {
      ok: false,
      code: 'DOCUMENT_REVOKED',
      errors: [`Documento "${entry.identification.documentId}" está REVOGADO e não pode ser projetado como rascunho elegível`],
    };
  }
  if (entry.states.includes('DESATUALIZADO')) {
    return {
      ok: false,
      code: 'DOCUMENT_STALE',
      errors: [`Documento "${entry.identification.documentId}" está DESATUALIZADO e não pode ser projetado como rascunho elegível`],
    };
  }

  const draft = {
    registryEntryId: `reg-${entry.identification.documentId}`,
    documentId: entry.identification.documentId,
    declaredIssuer: entry.identification.issuer || entry.identification.responsibleEntity,
    originObserved: entry.origin.observedDomain,
    originApproved: entry.origin.observedDomain,
    allowedHosts: [entry.origin.observedDomain],
    issuerAuthenticated: false,
    documentIdentity: entry.identification.title,
    documentVersion: entry.identification.version,
    expectedSha256: entry.integrity.sha256,
    ...(entry.integrity.extractedTextSha256 ? { extractedTextSha256: entry.integrity.extractedTextSha256 } : {}),
    extractionFormatVersion: PAGES_SERIALIZATION_FORMAT_VERSION,
    usageScope: entry.scope.editorialCategories.join(','),
    coveredModelsOrNorms: entry.scope.modelsOrNorms,
    allowedClaimDomains: entry.scope.allowedClaimDomains,
    restrictions: entry.scope.knownLimitations.join('; ') || 'Uso restrito ao escopo documentado',
    freshnessPolicy: {
      category: entry.identification.category.toLowerCase(),
      maxAgeDays: entry.scope.validityPeriod?.maxAgeDays ?? null,
      requiresNormativeVigency: entry.identification.category === 'DOCUMENTACAO_REGULATORIA' || entry.identification.category === 'ORGAO_PUBLICO_OFICIAL',
    },
    status: 'pending',
  };

  const schemaCheck = validateRegistryEntry(draft);
  return schemaCheck.valid
    ? { ok: true, code: 'OK', draft }
    : { ok: false, code: schemaCheck.code, errors: schemaCheck.errors };
}
