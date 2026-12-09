/**
 * schemas.js — Schemas e Validadores Estruturais do Núcleo de Confiança Isolado
 * AchadoCerto.VIP — Etapa 4B.22
 *
 * Responsabilidade:
 *  - Validar tipos, campos obrigatórios e invariantes de:
 *    ManifestHeader, RegistryEntry, DocumentRecord, EvidenceRecord, ClaimRecord e TrustDecision.
 *  - Bloquear campos comerciais proibidos (preço, comissão, desconto, payout).
 *  - Impedir que extração automática seja classificada como revisão humana.
 */

export const FORBIDDEN_COMMERCIAL_KEYS = new Set([
  'price',
  'priceMin',
  'priceMax',
  'priceOld',
  'discount',
  'commission',
  'commissionRate',
  'estimatedCommission',
  'payout',
]);

export const REGISTRY_ENTRY_STATUSES = new Set(['pending', 'approved', 'revoked', 'superseded']);
export const EXTRACTION_METHODS = new Set(['auto_lexical', 'auto_structured', 'human_curated']);
export const REVIEW_STATES = new Set(['unreviewed_auto', 'human_verified', 'human_rejected']);
export const CLAIM_SUPPORT_STATES = new Set([
  'direct_support',
  'partial_support',
  'contradicted',
  'unproven',
  'conflicting_sources',
  'stale',
]);
export const FRESHNESS_STATES = new Set(['CURRENT', 'STALE', 'UNKNOWN', 'PENDING_VERIFICATION']);

const SHA256_REGEX = /^[a-f0-9]{64}$/;
const DOMAIN_REGEX = /^[a-z0-9.-]+\.[a-z]{2,}$/;

const MANIFEST_ALLOWED_KEYS = new Set([
  'manifestId', 'manifestVersion', 'minAcceptedManifestVersion', 'keyId',
  'keyVersion', 'revokedKeyIds', 'signedAt', 'signatureAlgorithm', 'signature', 'entries',
]);
const REGISTRY_ENTRY_ALLOWED_KEYS = new Set([
  'registryEntryId', 'documentId', 'declaredIssuer', 'originObserved', 'originApproved',
  'allowedHosts', 'issuerAuthenticated', 'documentIdentity', 'documentVersion', 'expectedSha256',
  'extractedTextSha256', 'extractionFormatVersion', 'usageScope', 'coveredModelsOrNorms',
  'allowedClaimDomains', 'restrictions',
  'freshnessPolicy', 'status', 'approvedBy', 'approvedAt', 'revokedAt', 'revocationReason',
  'supersededByRegistryEntryId',
]);
const DOCUMENT_ALLOWED_KEYS = new Set([
  'documentId', 'sourceId', 'registryEntryId', 'originObserved', 'originApproved',
  'issuerAuthenticated', 'documentIdentity', 'documentVersion', 'localPath', 'sha256',
  'publishedAt', 'stillValidEvidence', 'supersededByDocumentId',
]);
const EVIDENCE_ALLOWED_KEYS = new Set([
  'evidenceId', 'documentId', 'documentSha256', 'page', 'section', 'literalExcerpt',
  'extractionMethod', 'reviewState', 'reviewedBy', 'reviewedAt', 'limitations',
]);
const CLAIM_ALLOWED_KEYS = new Set([
  'claimId', 'opportunityId', 'domain', 'text', 'requiresProof',
  'evidenceIds', 'supportState', 'contradictedByEvidenceIds',
]);
const TRUST_DECISION_ALLOWED_KEYS = new Set([
  'decisionId', 'documentId', 'registryEntryId', 'originStates', 'dimensions',
  'evidenceReviewSummary', 'evidenceStates', 'evidenceQuality', 'allowedStage',
  'decidedAt', 'code', 'reasons', 'limitations',
]);

function checkAllowedKeys(obj, allowedSet, errors, label) {
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      errors.push(`Campo inesperado em ${label}: "${key}"`);
    }
  }
}

/**
 * Valida URL estrita (apenas HTTPS, sem credenciais embutidas, sem porta não padrão e sem homógrafos).
 */
export function validateStrictHttpsUrl(rawUrl, allowedHosts = []) {
  if (!isNonEmptyString(rawUrl)) {
    return { valid: false, code: 'URL_INVALIDA', reason: 'URL ausente ou vazia' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, code: 'URL_MALFORMADA', reason: `URL malformada (${String(rawUrl)})` };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, code: 'PROTOCOLO_NAO_HTTPS', reason: `Protocolo não seguro (${parsed.protocol}); apenas HTTPS é permitido` };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, code: 'CREDENCIAL_EMBUTIDA_URL', reason: 'URL contém credenciais embutidas (user:pass)' };
  }
  if (parsed.port !== '') {
    return { valid: false, code: 'PORTA_NAO_PADRAO', reason: `Porta explícita não padrão rejeitada (${parsed.port})` };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (!DOMAIN_REGEX.test(host) || host.startsWith('xn--') || host.includes('.xn--')) {
    const explicitlyAllowed = allowedHosts.map(h => normalizeDomain(h)).filter(Boolean);
    if (!explicitlyAllowed.includes(host)) {
      return { valid: false, code: 'HOST_SUSPEITO_OU_INVALIDO', reason: `Hostname inválido ou punycode não autorizado (${parsed.hostname})` };
    }
  }
  if (allowedHosts.length > 0) {
    const normalizedAllowed = allowedHosts.map(h => normalizeDomain(h)).filter(Boolean);
    if (!normalizedAllowed.includes(host)) {
      return { valid: false, code: 'ORIGIN_NOT_APPROVED', reason: `Host "${host}" não consta na lista explícita de hosts autorizados (${normalizedAllowed.join(', ')})` };
    }
  }
  return { valid: true, code: 'OK', host, normalizedUrl: parsed.href };
}

/**
 * Busca recursivamente chaves comerciais proibidas em qualquer estrutura.
 * @param {unknown} obj
 * @returns {string[]}
 */
export function findForbiddenCommercialFields(obj) {
  if (!obj || typeof obj !== 'object') return [];
  const found = [];
  const visit = (node, prefix = '') => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${prefix}[${idx}]`));
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const keyPath = prefix ? `${prefix}.${k}` : k;
      if (FORBIDDEN_COMMERCIAL_KEYS.has(k)) {
        found.push(keyPath);
      }
      if (v && typeof v === 'object') visit(v, keyPath);
    }
  };
  visit(obj);
  return found;
}

export function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

export function isValidIsoDate(val) {
  if (!isNonEmptyString(val)) return false;
  const parsed = new Date(val);
  return !Number.isNaN(parsed.getTime());
}

export function isValidSha256(val) {
  return typeof val === 'string' && SHA256_REGEX.test(val.trim().toLowerCase());
}

export function normalizeDomain(rawDomain) {
  if (!isNonEmptyString(rawDomain)) return null;
  const clean = rawDomain.trim().toLowerCase().replace(/^www\./, '');
  return DOMAIN_REGEX.test(clean) ? clean : null;
}

function finalizeValidation(obj, errors, code = 'SCHEMA_INVALID') {
  const forbidden = findForbiddenCommercialFields(obj);
  if (forbidden.length > 0) {
    errors.push(`Campos comerciais proibidos detectados: ${forbidden.join(', ')}`);
    return { valid: false, code: 'FORBIDDEN_COMMERCIAL_FIELD', errors };
  }
  return errors.length === 0
    ? { valid: true, code: 'OK', errors: [] }
    : { valid: false, code, errors };
}

/**
 * Valida o cabeçalho do manifesto assinado (ManifestHeader).
 */
export function validateManifestHeader(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { valid: false, code: 'SCHEMA_INVALID', errors: ['Manifesto deve ser um objeto'] };
  }
  checkAllowedKeys(manifest, MANIFEST_ALLOWED_KEYS, errors, 'ManifestHeader');

  if (!isNonEmptyString(manifest.manifestId)) errors.push('manifestId obrigatório');
  if (!Number.isInteger(manifest.manifestVersion) || manifest.manifestVersion < 1) {
    errors.push('manifestVersion deve ser inteiro >= 1');
  }
  if (!Number.isInteger(manifest.minAcceptedManifestVersion) || manifest.minAcceptedManifestVersion < 1) {
    errors.push('minAcceptedManifestVersion deve ser inteiro >= 1');
  }
  if (!isNonEmptyString(manifest.keyId)) errors.push('keyId obrigatório');
  if (!Number.isInteger(manifest.keyVersion) || manifest.keyVersion < 1) {
    errors.push('keyVersion deve ser inteiro >= 1');
  }
  if (!Array.isArray(manifest.revokedKeyIds)) errors.push('revokedKeyIds deve ser um array');
  if (!isValidIsoDate(manifest.signedAt)) errors.push('signedAt deve ser data ISO válida');
  if (manifest.signatureAlgorithm !== 'Ed25519') errors.push('signatureAlgorithm deve ser "Ed25519"');
  if (!isNonEmptyString(manifest.signature)) errors.push('signature obrigatória');
  if (!Array.isArray(manifest.entries)) errors.push('entries deve ser um array');

  return finalizeValidation(manifest, errors);
}

/**
 * Valida uma entrada granular de aprovação de documento (RegistryEntry).
 */
export function validateRegistryEntry(entry) {
  const errors = [];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { valid: false, code: 'SCHEMA_INVALID', errors: ['RegistryEntry deve ser um objeto'] };
  }
  checkAllowedKeys(entry, REGISTRY_ENTRY_ALLOWED_KEYS, errors, 'RegistryEntry');

  if (!isNonEmptyString(entry.registryEntryId)) errors.push('registryEntryId obrigatório');
  if (!isNonEmptyString(entry.documentId)) errors.push('documentId obrigatório');
  if (!isNonEmptyString(entry.declaredIssuer)) errors.push('declaredIssuer obrigatório');
  if (!normalizeDomain(entry.originApproved)) errors.push('originApproved deve ser domínio válido');
  if (entry.originObserved !== undefined && entry.originObserved !== null && !normalizeDomain(entry.originObserved)) {
    errors.push('originObserved inválido');
  }
  if (typeof entry.issuerAuthenticated !== 'boolean') {
    errors.push('issuerAuthenticated deve ser booleano');
  }
  if (!isNonEmptyString(entry.documentIdentity)) errors.push('documentIdentity obrigatório');
  if (!isNonEmptyString(entry.documentVersion)) errors.push('documentVersion obrigatório');
  if (!isValidSha256(entry.expectedSha256)) errors.push('expectedSha256 deve ser SHA-256 hex (64 chars)');
  if (entry.extractedTextSha256 !== undefined && entry.extractedTextSha256 !== null && !isValidSha256(entry.extractedTextSha256)) {
    errors.push('extractedTextSha256 deve ser SHA-256 hex (64 chars)');
  }
  if (entry.extractionFormatVersion !== undefined && entry.extractionFormatVersion !== null && !isNonEmptyString(entry.extractionFormatVersion)) {
    errors.push('extractionFormatVersion deve ser string não vazia');
  }
  if (!isNonEmptyString(entry.usageScope)) errors.push('usageScope obrigatório');
  if (!Array.isArray(entry.coveredModelsOrNorms) || entry.coveredModelsOrNorms.length === 0) {
    errors.push('coveredModelsOrNorms deve ser array não vazio');
  }
  if (!Array.isArray(entry.allowedClaimDomains) || entry.allowedClaimDomains.length === 0) {
    errors.push('allowedClaimDomains deve ser array não vazio');
  }
  if (!REGISTRY_ENTRY_STATUSES.has(entry.status)) {
    errors.push(`status inválido (${String(entry.status)})`);
  }
  if (entry.status === 'approved') {
    if (!isNonEmptyString(entry.approvedBy)) errors.push('approvedBy obrigatório quando status=approved');
    if (!isValidIsoDate(entry.approvedAt)) errors.push('approvedAt obrigatório quando status=approved');
  }
  if (entry.status === 'revoked') {
    if (!isValidIsoDate(entry.revokedAt)) errors.push('revokedAt obrigatório quando status=revoked');
    if (!isNonEmptyString(entry.revocationReason)) errors.push('revocationReason obrigatório quando status=revoked');
  }
  if (entry.status === 'superseded' && !isNonEmptyString(entry.supersededByRegistryEntryId)) {
    errors.push('supersededByRegistryEntryId obrigatório quando status=superseded');
  }
  if (entry.freshnessPolicy !== undefined) {
    if (!entry.freshnessPolicy || typeof entry.freshnessPolicy !== 'object') {
      errors.push('freshnessPolicy deve ser objeto');
    } else {
      if (!isNonEmptyString(entry.freshnessPolicy.category)) errors.push('freshnessPolicy.category obrigatório');
      if (
        entry.freshnessPolicy.maxAgeDays !== undefined &&
        entry.freshnessPolicy.maxAgeDays !== null &&
        (!Number.isFinite(entry.freshnessPolicy.maxAgeDays) || entry.freshnessPolicy.maxAgeDays <= 0)
      ) {
        errors.push('freshnessPolicy.maxAgeDays deve ser número positivo ou null');
      }
    }
  }

  return finalizeValidation(entry, errors);
}

/**
 * Valida o registro de documento custodiado (DocumentRecord).
 */
export function validateDocumentRecord(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { valid: false, code: 'SCHEMA_INVALID', errors: ['DocumentRecord deve ser um objeto'] };
  }
  checkAllowedKeys(doc, DOCUMENT_ALLOWED_KEYS, errors, 'DocumentRecord');

  if (!isNonEmptyString(doc.documentId)) errors.push('documentId obrigatório');
  if (!isNonEmptyString(doc.sourceId)) errors.push('sourceId obrigatório');
  if (!isNonEmptyString(doc.documentIdentity)) errors.push('documentIdentity obrigatório');
  if (!isNonEmptyString(doc.documentVersion)) errors.push('documentVersion obrigatório');
  if (!isValidSha256(doc.sha256)) errors.push('sha256 deve ser SHA-256 hex válido');
  if (typeof doc.issuerAuthenticated !== 'boolean') errors.push('issuerAuthenticated deve ser booleano');
  if (doc.publishedAt !== undefined && doc.publishedAt !== null && !isValidIsoDate(doc.publishedAt)) {
    errors.push('publishedAt inválido');
  }
  if (doc.originObserved !== undefined && doc.originObserved !== null) {
    if (typeof doc.originObserved !== 'object' || !normalizeDomain(doc.originObserved.domain)) {
      errors.push('originObserved.domain inválido');
    }
  }
  if (doc.originApproved !== undefined && doc.originApproved !== null && !normalizeDomain(doc.originApproved)) {
    errors.push('originApproved inválido');
  }

  return finalizeValidation(doc, errors);
}

/**
 * Valida um registro de evidência localizada (EvidenceRecord).
 * Impede que extração automática seja marcada como conferência humana.
 */
export function validateEvidenceRecord(ev) {
  const errors = [];
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
    return { valid: false, code: 'SCHEMA_INVALID', errors: ['EvidenceRecord deve ser um objeto'] };
  }
  checkAllowedKeys(ev, EVIDENCE_ALLOWED_KEYS, errors, 'EvidenceRecord');

  if (!isNonEmptyString(ev.evidenceId)) errors.push('evidenceId obrigatório');
  if (!isNonEmptyString(ev.documentId)) errors.push('documentId obrigatório');
  if (!isValidSha256(ev.documentSha256)) errors.push('documentSha256 deve ser SHA-256 hex válido');
  if (ev.page !== undefined && ev.page !== null && (!Number.isInteger(ev.page) || ev.page < 1)) {
    errors.push('page deve ser inteiro >= 1');
  }
  if (!isNonEmptyString(ev.section)) errors.push('section obrigatório');
  if (!isNonEmptyString(ev.literalExcerpt)) errors.push('literalExcerpt obrigatório');
  if (!EXTRACTION_METHODS.has(ev.extractionMethod)) {
    errors.push(`extractionMethod inválido (${String(ev.extractionMethod)})`);
  }
  if (!REVIEW_STATES.has(ev.reviewState)) {
    errors.push(`reviewState inválido (${String(ev.reviewState)})`);
  }

  const isAutoExtraction = ev.extractionMethod === 'auto_lexical' || ev.extractionMethod === 'auto_structured';
  if (isAutoExtraction && ev.reviewState === 'human_verified') {
    errors.push('Extração automática não pode ser classificada como human_verified');
  }
  if (ev.reviewState === 'human_verified') {
    if (!isNonEmptyString(ev.reviewedBy)) errors.push('reviewedBy obrigatório para human_verified');
    if (!isValidIsoDate(ev.reviewedAt)) errors.push('reviewedAt obrigatório para human_verified');
  }

  return finalizeValidation(ev, errors);
}

/**
 * Valida um registro de afirmação editorial (ClaimRecord).
 */
export function validateClaimRecord(claim) {
  const errors = [];
  if (!claim || typeof claim !== 'object' || Array.isArray(claim)) {
    return { valid: false, code: 'SCHEMA_INVALID', errors: ['ClaimRecord deve ser um objeto'] };
  }
  checkAllowedKeys(claim, CLAIM_ALLOWED_KEYS, errors, 'ClaimRecord');

  if (!isNonEmptyString(claim.claimId)) errors.push('claimId obrigatório');
  if (!isNonEmptyString(claim.domain)) errors.push('domain obrigatório');
  if (!isNonEmptyString(claim.text)) errors.push('text obrigatório');
  if (typeof claim.requiresProof !== 'boolean') errors.push('requiresProof deve ser booleano');
  if (!Array.isArray(claim.evidenceIds)) errors.push('evidenceIds deve ser array');
  if (claim.supportState !== undefined && !CLAIM_SUPPORT_STATES.has(claim.supportState)) {
    errors.push(`supportState inválido (${String(claim.supportState)})`);
  }

  return finalizeValidation(claim, errors);
}

/**
 * Valida uma decisão de confiança consolidada (TrustDecision).
 */
export function validateTrustDecision(decision) {
  const errors = [];
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) {
    return { valid: false, code: 'SCHEMA_INVALID', errors: ['TrustDecision deve ser um objeto'] };
  }
  checkAllowedKeys(decision, TRUST_DECISION_ALLOWED_KEYS, errors, 'TrustDecision');

  if (!isNonEmptyString(decision.decisionId)) errors.push('decisionId obrigatório');
  if (!isNonEmptyString(decision.documentId)) errors.push('documentId obrigatório');
  if (!decision.dimensions || typeof decision.dimensions !== 'object') {
    errors.push('dimensions obrigatório');
  } else {
    for (const flag of [
      'identification',
      'documentIntegrity',
      'contentHashVerified',
      'provenance',
      'authenticity',
      'excerptLocated',
      'humanReviewAuthenticated',
      'editorialSupport',
    ]) {
      if (typeof decision.dimensions[flag] !== 'boolean') {
        errors.push(`dimensions.${flag} deve ser booleano`);
      }
    }
    if (!FRESHNESS_STATES.has(decision.dimensions.freshness)) {
      errors.push(`dimensions.freshness inválido (${String(decision.dimensions.freshness)})`);
    }
  }
  if (!isNonEmptyString(decision.allowedStage)) errors.push('allowedStage obrigatório');
  if (!isValidIsoDate(decision.decidedAt)) errors.push('decidedAt deve ser data ISO válida');

  return finalizeValidation(decision, errors);
}
