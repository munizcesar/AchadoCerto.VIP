/**
 * opportunity-scorer.js — Pontuação Editorial Recalibrada e Auditável
 * AchadoCerto.VIP — Etapa 4B.19.6
 *
 * Correções da Etapa 4B.19.6:
 *  - Comparação de marca, modelo (`PE-38` vs `PE-10`) e tensão elétrica (`220V` vs `127V`).
 *  - Rejeição de `consultedAt` / `publishedAt` no futuro (`DATA_FUTURA_INVALIDA`, 0 pts).
 *  - Cobertura agregada real de `claims[]` entre múltiplas fontes válidas e coerentes,
 *    sem confiar cegamente em `coversClaims` e sem somar fontes incompatíveis.
 *  - Exigência de proveniência completa para `stillValid: true` em normas.
 *  - Rejeição de `supports` puramente genérico sem afirmação técnica identificável.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { extractProductIdentity, tokenizeEditorialText } from './inventory-analyzer.js';
import { evaluateOpportunityTrust, isTrustEvaluationEnabled } from '../trust/trust-adapter.js';

const DEFAULT_AUTHORIZED_SOURCE_ROOTS = [
  path.resolve(process.cwd(), 'data', 'sources'),
  path.resolve(process.cwd(), 'docs', 'sources'),
];
const ALLOWED_LOCAL_EXTENSIONS = new Set(['.pdf', '.txt', '.md', '.json']);
const MAX_LOCAL_SOURCE_BYTES = 5 * 1024 * 1024;
const SENSITIVE_PATH_PATTERN = /(?:^|[\\/])(?:\.env(?:\..*)?|id_rsa|.*\.pem|.*\.key|credentials.*\.json|secrets?.*)$/i;
const SENSITIVE_OUTPUT_KEY_PATTERN = /^(?:documentBytes|documentContent|rawContent|fileContent|privateKey|api_key|apikey|secret|password|token|credential)$/i;
const NEGATION_CLAUSE_PATTERN = /\b(?:nao|sem|ausencia|inexistente|nunca|jamais|proibido|isento|desprovido)\b/i;

function normalizeDomain(rawDomain) {
  const clean = String(rawDomain || '').trim().toLowerCase().replace(/^www\./, '');
  if (!clean || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(clean)) return null;
  return clean;
}

function normalizeAndValidateUrl(rawUrl) {
  if (rawUrl === undefined || rawUrl === null || String(rawUrl).trim() === '') {
    return { provided: false, valid: false, normalizedUrl: null, domain: null };
  }
  try {
    const parsed = new URL(String(rawUrl).trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { provided: true, valid: false, normalizedUrl: null, domain: null, reason: `Protocolo de URL não permitido (${parsed.protocol})` };
    }
    const domain = normalizeDomain(parsed.hostname);
    if (!domain) {
      return { provided: true, valid: false, normalizedUrl: null, domain: null, reason: `Domínio inválido na URL (${parsed.hostname})` };
    }
    return { provided: true, valid: true, normalizedUrl: parsed.href, domain };
  } catch {
    return { provided: true, valid: false, normalizedUrl: null, domain: null, reason: `URL malformada (${String(rawUrl)})` };
  }
}

function cloneSanitizedValue(value) {
  if (value === null || value === undefined) return value;
  if (Buffer.isBuffer(value)) return undefined;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) {
    return value.map(item => cloneSanitizedValue(item)).filter(item => item !== undefined);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_OUTPUT_KEY_PATTERN.test(k)) continue;
      const cloned = cloneSanitizedValue(v);
      if (cloned !== undefined) out[k] = cloned;
    }
    return out;
  }
  return value;
}

export const DEFAULT_SCORE_WEIGHTS = {
  consumerUtility: 20,
  needClarity: 15,
  searchIntent: 10,
  differentiation: 10,
  sourceQuality: 15,
  calendarFit: 10,
  evergreenLongevity: 10,
  naturalProductFit: 10,
};

const TECHNICAL_SOURCE_TYPES = new Set([
  'official_manual',
  'official_source',
  'regulatory_body',
  'manufacturer_documentation',
  'independent_study',
  'independent_test',
  'institutional_source',
]);

const PRODUCT_DOMAIN_MARKERS = [
  { domain: 'fritadeira', pattern: /\b(?:air[\s-]?fryer|fritadeira)\b/i },
  { domain: 'liquidificador', pattern: /\bliquidificador\b/i },
  { domain: 'panela_pressao', pattern: /\bpanela(?:s)?\s+de\s+press[aã]o\b/i },
  { domain: 'cafeteira', pattern: /\bcafeteira\b/i },
  { domain: 'umidificador', pattern: /\bumidificador\b/i },
  { domain: 'climatizador', pattern: /\bclimatizador\b/i },
  { domain: 'geladeira', pattern: /\b(?:geladeira|refrigerador)\b/i },
  { domain: 'protetor_solar', pattern: /\b(?:protetor\s+solar|fotoprotetor)\b/i },
  { domain: 'suplemento', pattern: /\bsuplemento(?:s)?\b/i },
  { domain: 'eletrica_tomada', pattern: /\b(?:voltagem|tomada|nbr\s*14136|127v|220v)\b/i },
];

const VAGUE_SUPPORTS_PATTERN = /^(?:informa[çc][õo]es\s+gerais|detalhes\s+(?:gerais|do\s+produto)|uso\s+dom[eé]stico|aspectos\s+gerais)\b/i;

function extractDomains(text) {
  const clean = String(text || '');
  const found = new Set();
  for (const item of PRODUCT_DOMAIN_MARKERS) {
    if (item.pattern.test(clean)) found.add(item.domain);
  }
  return found;
}

function detectForbiddenCommissionInfluence(opportunity) {
  const forbiddenKeys = ['commission', 'commissionRate', 'estimatedCommission', 'payout', 'price', 'priceMin', 'priceMax'];
  const found = [];
  for (const key of forbiddenKeys) {
    if (opportunity && Object.prototype.hasOwnProperty.call(opportunity, key) && opportunity[key] !== undefined) {
      found.push(key);
    }
  }
  return found;
}

function hasValidNormativeProvenance(src, referenceDate) {
  if (src.stillValid !== true) return false;
  const ev = src.stillValidEvidence;
  if (!ev || typeof ev !== 'object') return false;
  if (!ev.issuer || !ev.normId || !ev.justification || !ev.verifiedAt) return false;
  const parsed = new Date(ev.verifiedAt);
  if (Number.isNaN(parsed.getTime())) return false;
  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate || Date.now());
  return parsed.getTime() <= refDate.getTime();
}

function checkSourceTopicCoherence(opportunity, src) {
  const oppText = `${opportunity.title || ''} ${opportunity.topic || ''} ${(opportunity.keywords || []).join(' ')}`;
  const srcText = `${src.id || ''} ${src.supports || ''} ${src.appliesTo || ''}`;

  const oppDomains = extractDomains(oppText);
  const srcDomains = extractDomains(srcText);

  if (oppDomains.size > 0 && srcDomains.size > 0) {
    const sharesDomain = [...oppDomains].some(d => srcDomains.has(d));
    if (!sharesDomain) {
      return {
        status: 'NAO_RELACIONADA',
        reason: `Fonte de domínio diferente (${[...srcDomains].join(', ')}) para pauta de (${[...oppDomains].join(', ')})`,
      };
    }
  }

  const oppId = extractProductIdentity(oppText);
  const srcId = extractProductIdentity(srcText);

  // Conflito de tensão elétrica quando ambos declaram voltagem distinta (e nenhuma é bivolt)
  if (oppId.voltage && srcId.voltage && oppId.voltage !== 'bivolt' && srcId.voltage !== 'bivolt' && oppId.voltage !== srcId.voltage) {
    return {
      status: 'CONFLITO_TENSAO',
      reason: `Conflito de tensão elétrica: pauta ${oppId.voltage} vs. fonte ${srcId.voltage}`,
    };
  }

  // Conflito de modelo específico (ex.: PE-38 vs PE-10)
  if (oppId.primaryModel && srcId.primaryModel && oppId.primaryModel !== srcId.primaryModel) {
    return {
      status: 'MODELO_DIFERENTE',
      reason: `Fonte referente a outro modelo (${srcId.primaryModel}) para pauta de (${oppId.primaryModel})`,
    };
  }

  // Pauta exige modelo específico, mas fonte é apenas genérica da categoria
  if (oppId.primaryModel && !srcId.primaryModel && src.scope !== 'category_general') {
    return {
      status: 'GENERICA_CATEGORIA',
      reason: `Fonte genérica da categoria sem identificação do modelo ${oppId.primaryModel}`,
    };
  }

  if (oppDomains.size > 0 && srcDomains.size > 0) {
    return { status: 'COERENTE', reason: 'Domínio, modelo e variante compatíveis com a pauta' };
  }

  const oppTokens = new Set(tokenizeEditorialText(oppText));
  const srcTokens = tokenizeEditorialText(srcText);
  const overlapCount = srcTokens.filter(t => oppTokens.has(t)).length;

  if (overlapCount >= 2 || (src.appliesTo && src.appliesTo === opportunity.id)) {
    return { status: 'COERENTE', reason: 'Aderência temática identificada entre pauta e afirmação sustentada' };
  }

  return {
    status: 'PENDENTE_REVISAO',
    reason: 'Coerência temática não confirmada com segurança pelas regras automáticas',
  };
}

function evaluateSourceFreshness(src, referenceDate) {
  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate || Date.now());

  if (src.stillValid === true) {
    if (hasValidNormativeProvenance(src, refDate)) {
      return { status: 'VIGENTE', penalty: 0, invalid: false, reason: 'Vigência normativa documentada e verificada' };
    }
    return {
      status: 'VALIDADE_NAO_CONFIRMADA',
      penalty: 4,
      invalid: false,
      reason: 'stillValid declarado sem proveniência completa (órgão, norma, data e justificativa)',
    };
  }

  const dateStr = src.consultedAt || src.publishedAt || null;
  if (!dateStr) {
    return {
      status: 'ATUALIDADE_NAO_CONFIRMADA',
      penalty: 3,
      invalid: false,
      reason: 'Sem data de consulta/publicação ou confirmação de vigência',
    };
  }

  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) {
    return {
      status: 'DATA_INVALIDA',
      penalty: 5,
      invalid: false,
      reason: 'Data de consulta/publicação em formato inválido',
    };
  }

  const ageDays = Math.floor((refDate.getTime() - parsed.getTime()) / 86400000);
  if (ageDays < 0) {
    return {
      status: 'DATA_FUTURA_INVALIDA',
      penalty: 15,
      invalid: true,
      reason: `Data no futuro (${dateStr}) em relação à data de referência`,
    };
  }

  const maxDays = (src.type === 'independent_study' || src.type === 'independent_test') ? 1095 : 730;
  if (ageDays > maxDays) {
    return {
      status: 'INCERTEZA_ATUALIDADE',
      penalty: 6,
      invalid: false,
      reason: `Fonte com ${ageDays} dias sem confirmação de vigência atual`,
    };
  }

  return { status: 'ATUAL', penalty: 0, invalid: false, reason: 'Fonte recente dentro da janela de validade' };
}

export function safeReadAuthorizedLocalFile(localPath, {
  authorizedRoots = DEFAULT_AUTHORIZED_SOURCE_ROOTS,
  maxBytes = MAX_LOCAL_SOURCE_BYTES,
  allowedExtensions = ALLOWED_LOCAL_EXTENSIONS,
  fileSystem = fs,
} = {}) {
  if (!localPath || typeof localPath !== 'string') {
    return { ok: false, code: 'CAMINHO_INVALIDO', reason: 'Caminho local inválido ou vazio' };
  }

  if (SENSITIVE_PATH_PATTERN.test(localPath)) {
    return { ok: false, code: 'CAMINHO_SENSIVEL_BLOQUEADO', reason: `Leitura bloqueada para arquivo sensível (${localPath})` };
  }

  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(localPath)) {
    return { ok: false, code: 'TRAVERSAL_BLOQUEADO', reason: `Tentativa de traversal (..) bloqueada (${localPath})` };
  }

  const resolved = path.resolve(localPath);
  const isInsideAuthorizedRoot = authorizedRoots.some((root) => {
    const resolvedRoot = path.resolve(root);
    return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep);
  });

  if (!isInsideAuthorizedRoot) {
    return { ok: false, code: 'FORA_DO_DIRETORIO_AUTORIZADO', reason: `Caminho fora dos diretórios autorizados (${resolved})` };
  }

  const ext = path.extname(resolved).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    return { ok: false, code: 'TIPO_ARQUIVO_INCOMPATIVEL', reason: `Extensão não permitida (${ext || 'sem extensão'})` };
  }

  try {
    if (!fileSystem.existsSync(resolved)) {
      return { ok: false, code: 'ARQUIVO_LOCAL_AUSENTE', reason: `Arquivo local ausente (${resolved})` };
    }

    const stat = fileSystem.lstatSync(resolved);
    if (stat.isSymbolicLink()) {
      return { ok: false, code: 'SYMLINK_BLOQUEADO', reason: `Links simbólicos não são permitidos (${resolved})` };
    }
    if (!stat.isFile()) {
      return { ok: false, code: 'NAO_E_ARQUIVO_REGULAR', reason: `Caminho não corresponde a arquivo regular (${resolved})` };
    }
    if (stat.size > maxBytes) {
      return { ok: false, code: 'ARQUIVO_MUITO_GRANDE', reason: `Arquivo excede limite máximo de ${maxBytes} bytes (${stat.size} bytes)` };
    }

    const bytes = fileSystem.readFileSync(resolved);
    if (bytes.length !== stat.size || bytes.length > maxBytes) {
      return { ok: false, code: 'ARQUIVO_ALTERADO_NA_LEITURA', reason: `Tamanho do arquivo alterado durante a leitura (${resolved})` };
    }

    return { ok: true, resolvedPath: resolved, bytes };
  } catch (err) {
    return { ok: false, code: 'ERRO_LEITURA_FONTE', reason: `Erro ao ler arquivo local (${resolved}): ${err.message}` };
  }
}

function hasEffectiveConsultationProof(src, referenceDate = new Date(), options = {}) {
  if (
    src?.documentAccessible === false ||
    src?.provenanceStatus === 'ARQUIVO_LOCAL_AUSENTE' ||
    src?.provenanceStatus === 'ERRO_LEITURA_FONTE'
  ) {
    return {
      valid: false,
      unavailable: true,
      securityBlocked: false,
      integrityFailure: false,
      identityMismatch: false,
      unsubstantiatedVerified: false,
      integrityValid: false,
      authenticityVerified: false,
      reason: `Fonte "${src?.id || 'sem_id'}" indisponível ou ilegível (${src?.provenanceStatus || 'indisponivel'})`,
    };
  }

  let bytes = null;
  let readFromAuthorizedLocal = false;
  if (src?.localPath) {
    const localRead = safeReadAuthorizedLocalFile(src.localPath, {
      authorizedRoots: options.authorizedSourceRoots || DEFAULT_AUTHORIZED_SOURCE_ROOTS,
    });
    if (!localRead.ok) {
      const isSecurityBlock = localRead.code !== 'ARQUIVO_LOCAL_AUSENTE' && localRead.code !== 'ERRO_LEITURA_FONTE';
      return {
        valid: false,
        unavailable: !isSecurityBlock,
        securityBlocked: isSecurityBlock,
        integrityFailure: false,
        identityMismatch: false,
        unsubstantiatedVerified: false,
        integrityValid: false,
        authenticityVerified: false,
        blockCode: localRead.code,
        reason: localRead.reason,
      };
    }
    bytes = localRead.bytes;
    readFromAuthorizedLocal = true;
  } else if (src?.documentBytes !== undefined && src?.documentBytes !== null) {
    bytes = Buffer.isBuffer(src.documentBytes) ? src.documentBytes : Buffer.from(String(src.documentBytes), 'utf8');
  }

  const proof = src?.consultationProof;
  const declaredSha256 = String(proof?.sha256 || src?.sha256 || '').trim().toLowerCase();
  const hasValidHexSha = /^[a-f0-9]{64}$/.test(declaredSha256);

  let integrityValid = false;
  if (bytes && declaredSha256) {
    const computedSha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (computedSha !== declaredSha256) {
      return {
        valid: false,
        unavailable: false,
        securityBlocked: false,
        integrityFailure: true,
        identityMismatch: false,
        unsubstantiatedVerified: false,
        integrityValid: false,
        authenticityVerified: false,
        reason: `Falha de integridade SHA-256 para "${src?.id || 'sem_id'}": hash divergente do documento consultado`,
      };
    }
    integrityValid = hasValidHexSha;
  }

  const textContent = typeof src?.documentContent === 'string'
    ? src.documentContent
    : (bytes ? bytes.toString('utf8') : '');
  const declaredIdentity = String(proof?.documentIdentity || src?.documentIdentity || '').trim();

  if (textContent && declaredIdentity) {
    const idTokens = tokenizeEditorialText(declaredIdentity);
    const contentTokens = new Set(tokenizeEditorialText(textContent));
    const idModel = extractProductIdentity(declaredIdentity);
    const contentModel = extractProductIdentity(textContent);

    // Divergência explícita de código de modelo entre identidade declarada e conteúdo
    if (idModel.primaryModel && contentModel.primaryModel && idModel.primaryModel !== contentModel.primaryModel) {
      return {
        valid: false,
        unavailable: false,
        securityBlocked: false,
        integrityFailure: false,
        identityMismatch: true,
        unsubstantiatedVerified: false,
        integrityValid,
        authenticityVerified: false,
        reason: `Identidade documental "${declaredIdentity}" (${idModel.primaryModel}) conflita com conteúdo (${contentModel.primaryModel})`,
      };
    }

    if (idModel.primaryModel && !contentModel.primaryModel) {
      return {
        valid: false,
        unavailable: false,
        securityBlocked: false,
        integrityFailure: false,
        identityMismatch: true,
        unsubstantiatedVerified: false,
        integrityValid,
        authenticityVerified: false,
        reason: `Conteúdo documental não identifica o modelo declarado (${idModel.primaryModel})`,
      };
    }

    if (proof?.documentVersion) {
      const verMatch = textContent.match(/\b(?:v(?:ers[aã]o)?|rev\.?)\s*[:\-]?\s*([0-9]+(?:\.[0-9]+)*)\b/i);
      if (verMatch && verMatch[1] !== String(proof.documentVersion)) {
        return {
          valid: false,
          unavailable: false,
          securityBlocked: false,
          integrityFailure: false,
          identityMismatch: true,
          unsubstantiatedVerified: false,
          integrityValid,
          authenticityVerified: false,
          reason: `Versão documental divergente: declarada ${proof.documentVersion}, encontrada ${verMatch[1]}`,
        };
      }
    }

    if (idTokens.length > 0) {
      const idHits = idTokens.filter(t => contentTokens.has(t)).length;
      if ((idHits / idTokens.length) < 0.7) {
        return {
          valid: false,
          unavailable: false,
          securityBlocked: false,
          integrityFailure: false,
          identityMismatch: true,
          unsubstantiatedVerified: false,
          integrityValid,
          authenticityVerified: false,
          reason: `Identidade documental "${declaredIdentity}" incompatível com o conteúdo real do documento`,
        };
      }
    }
  }

  if (src?.localVerified === true && !readFromAuthorizedLocal) {
    return {
      valid: false,
      unavailable: false,
      securityBlocked: false,
      integrityFailure: false,
      identityMismatch: false,
      unsubstantiatedVerified: true,
      integrityValid,
      authenticityVerified: false,
      reason: `Fonte "${src?.id || 'sem_id'}" declarou localVerified=true sem leitura em diretório autorizado`,
    };
  }

  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate || Date.now());
  const verifiedAtDate = proof?.verifiedAt ? new Date(proof.verifiedAt) : null;
  if (verifiedAtDate && !Number.isNaN(verifiedAtDate.getTime()) && verifiedAtDate.getTime() > refDate.getTime()) {
    return {
      valid: false,
      unavailable: false,
      securityBlocked: false,
      integrityFailure: false,
      identityMismatch: false,
      futureDateInvalid: true,
      unsubstantiatedVerified: false,
      integrityValid,
      provenanceVerified: false,
      authenticityVerified: false,
      textContent,
      declaredSha256,
      declaredIdentity,
      reason: `Data de verificação no futuro (${proof.verifiedAt}) para "${src?.id || 'sem_id'}"`,
    };
  }

  const attestation = src?.originAttestation || proof?.originAttestation;
  if (attestation && typeof attestation === 'object') {
    const attSha = String(attestation.sha256 || '').trim().toLowerCase();
    if (attSha && declaredSha256 && attSha !== declaredSha256) {
      return {
        valid: false,
        unavailable: false,
        securityBlocked: false,
        integrityFailure: true,
        identityMismatch: false,
        unsubstantiatedVerified: false,
        integrityValid: false,
        provenanceVerified: false,
        authenticityVerified: false,
        textContent,
        declaredSha256,
        declaredIdentity,
        reason: `Atestação de origem vinculada a SHA-256 divergente para "${src?.id || 'sem_id'}"`,
      };
    }
    const attIdentity = String(attestation.documentIdentity || '').trim();
    if (attIdentity && declaredIdentity && attIdentity !== declaredIdentity) {
      return {
        valid: false,
        unavailable: false,
        securityBlocked: false,
        integrityFailure: false,
        identityMismatch: true,
        unsubstantiatedVerified: false,
        integrityValid,
        provenanceVerified: false,
        authenticityVerified: false,
        textContent,
        declaredSha256,
        declaredIdentity,
        reason: `Atestação de origem vinculada a identidade documental divergente ("${attIdentity}" vs "${declaredIdentity}")`,
      };
    }
  }

  const urlCheck = normalizeAndValidateUrl(src?.url);
  if (urlCheck.provided && !urlCheck.valid) {
    return {
      valid: false,
      unavailable: false,
      securityBlocked: false,
      integrityFailure: false,
      identityMismatch: false,
      domainMismatch: true,
      unsubstantiatedVerified: false,
      integrityValid,
      provenanceVerified: false,
      authenticityVerified: false,
      textContent,
      declaredSha256,
      declaredIdentity,
      reason: urlCheck.reason,
    };
  }

  const rawDeclaredDomain = attestation?.officialDomain || src?.officialDomain;
  const declaredDomain = rawDeclaredDomain ? normalizeDomain(rawDeclaredDomain) : null;
  if (rawDeclaredDomain && !declaredDomain) {
    return {
      valid: false,
      unavailable: false,
      securityBlocked: false,
      integrityFailure: false,
      identityMismatch: false,
      domainMismatch: true,
      unsubstantiatedVerified: false,
      integrityValid,
      provenanceVerified: false,
      authenticityVerified: false,
      textContent,
      declaredSha256,
      declaredIdentity,
      reason: `officialDomain declarado inválido (${String(rawDeclaredDomain)})`,
    };
  }

  if (urlCheck.valid && declaredDomain) {
    const matchesDeclared = urlCheck.domain === declaredDomain || urlCheck.domain.endsWith(`.${declaredDomain}`);
    if (!matchesDeclared) {
      return {
        valid: false,
        unavailable: false,
        securityBlocked: false,
        integrityFailure: false,
        identityMismatch: false,
        domainMismatch: true,
        unsubstantiatedVerified: false,
        integrityValid,
        provenanceVerified: false,
        authenticityVerified: false,
        textContent,
        declaredSha256,
        declaredIdentity,
        reason: `Divergência entre domínio efetivo da URL (${urlCheck.domain}) e officialDomain declarado (${declaredDomain})`,
      };
    }
  }

  // Etapa 4B.20.6: Sem mecanismo criptográfico/registro confiável independente,
  // nem readFromAuthorizedLocal nem originAttestation autodeclarado provam autenticidade oficial.
  const authenticityVerified = false;
  const provenanceVerified = Boolean(readFromAuthorizedLocal || urlCheck.valid);

  if (String(src?.verificationStatus || '') === 'verified' && !authenticityVerified) {
    return {
      valid: false,
      unavailable: false,
      securityBlocked: false,
      integrityFailure: false,
      identityMismatch: false,
      unsubstantiatedVerified: true,
      integrityValid,
      provenanceVerified,
      authenticityVerified: false,
      textContent,
      declaredSha256,
      declaredIdentity,
      attestation,
      reason: integrityValid
        ? `Fonte "${src?.id || 'sem_id'}" possui integridade SHA-256 válida, mas autenticidade oficial da origem não comprovada (autodeclaração/custódia local não substitui verificação independente)`
        : `Fonte "${src?.id || 'sem_id'}" com verificationStatus "verified" sem comprovação de integridade e autenticidade`,
    };
  }

  return {
    valid: true,
    unavailable: false,
    securityBlocked: false,
    integrityFailure: false,
    identityMismatch: false,
    unsubstantiatedVerified: false,
    integrityValid,
    provenanceVerified,
    authenticityVerified: false,
    textContent,
    declaredSha256,
    declaredIdentity,
    attestation,
  };
}

function hasNegationContradiction(targetText, documentText) {
  if (!documentText || !targetText) return false;
  const targetTokens = new Set(tokenizeEditorialText(targetText));
  if (targetTokens.size === 0) return false;

  const clauses = String(documentText)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[.!?;]+/);

  for (const clause of clauses) {
    if (!NEGATION_CLAUSE_PATTERN.test(clause)) continue;
    const clauseTokens = tokenizeEditorialText(clause);
    const overlap = clauseTokens.filter(t => targetTokens.has(t)).length;
    const minOverlap = targetTokens.size <= 2 ? 1 : 2;
    if (overlap >= minOverlap) {
      return true;
    }
  }
  return false;
}

/**
 * Validação heurística/lexical de aderência entre afirmação, `supports` e conteúdo documental real.
 * Limitação conhecida: não substitui verificação semântica completa nem leitura integral.
 */
function claimSupportedByText(claim, supportsText, documentText = '') {
  const claimQuery = `${claim?.text || ''} ${(claim?.keywords || []).join(' ')}`;
  const claimTokens = tokenizeEditorialText(claimQuery);
  if (claimTokens.length === 0) return { supported: false, contradicted: false };

  const minHits = Math.min(2, claimTokens.length);
  const supportTokens = new Set(tokenizeEditorialText(supportsText));
  const supportHits = claimTokens.filter(t => supportTokens.has(t)).length;
  const supportMatches = supportHits >= minHits && (supportHits / claimTokens.length) >= 0.4;

  if (!documentText || !String(documentText).trim()) {
    return { supported: supportMatches, contradicted: false };
  }

  if (hasNegationContradiction(claimQuery, documentText)) {
    return {
      supported: false,
      contradicted: true,
      reason: `Conteúdo documental contradiz ou nega a afirmação "${claim?.text || claim?.id || 'sem_id'}"`,
    };
  }

  const docTokens = new Set(tokenizeEditorialText(documentText));
  const docHits = claimTokens.filter(t => docTokens.has(t)).length;
  const docMatches = docHits >= minHits && (docHits / claimTokens.length) >= 0.4;

  return { supported: supportMatches && docMatches, contradicted: false };
}

/**
 * Classifica as fontes tipadas com verificação de `supports`, modelo/tensão,
 * atualidade (sem datas futuras) e cobertura agregada real de `claims[]`.
 */
export function evaluateTypedSources(opportunity, referenceDate = new Date(), options = {}) {
  const sources = Array.isArray(opportunity.sources) ? opportunity.sources : [];
  const requiredClaims = Array.isArray(opportunity.claims)
    ? opportunity.claims.filter(c => c && c.requiresProof !== false)
    : [];

  const sourceDetails = [];
  const uncertainties = [];
  const coveredClaimIds = new Set();
  const seenAttestations = new Map();

  let bestTechnicalScore = 0;
  let hasCoherentTechnicalSource = false;
  let hasVerifiedAndCurrent = false;
  let hasPendingCoherenceReview = false;
  let hasUnrelatedOrMismatch = false;
  let hasUnavailableSource = false;
  let hasIntegrityOrIdentityFailure = false;
  let hasContradiction = false;
  let hasExplicitPartialFlag = false;
  let hasIdentifiedSource = false;
  let hasByteIntegrity = false;
  let hasProvenance = false;
  let hasAuthenticOrigin = false;

  for (const src of sources) {
    const type = String(src?.type || 'unverified_reference');
    const status = String(src?.verificationStatus || 'unverified');
    const supportsText = typeof src?.supports === 'string' ? src.supports.trim() : '';

    if (src?.id && (src?.issuer || src?.documentModel || src?.normId || src?.consultationProof?.documentIdentity || src?.url || src?.localPath)) {
      hasIdentifiedSource = true;
    }

    const proofCheck = hasEffectiveConsultationProof(src, referenceDate, options);
    if (proofCheck.securityBlocked) {
      hasIntegrityOrIdentityFailure = true;
      uncertainties.push(proofCheck.reason);
      sourceDetails.push({ id: src?.id || null, type, status: proofCheck.blockCode || 'ACESSO_LOCAL_BLOQUEADO', score: 0, reason: proofCheck.reason });
      continue;
    }
    if (proofCheck.unavailable) {
      hasUnavailableSource = true;
      uncertainties.push(proofCheck.reason);
      sourceDetails.push({ id: src?.id || null, type, status: 'FONTE_INDISPONIVEL', score: 0, reason: proofCheck.reason });
      continue;
    }
    if (proofCheck.integrityFailure) {
      hasIntegrityOrIdentityFailure = true;
      uncertainties.push(proofCheck.reason);
      sourceDetails.push({ id: src?.id || null, type, status: 'INTEGRIDADE_HASH_INVALIDA', score: 0, reason: proofCheck.reason });
      continue;
    }
    if (proofCheck.identityMismatch) {
      hasIntegrityOrIdentityFailure = true;
      uncertainties.push(proofCheck.reason);
      sourceDetails.push({ id: src?.id || null, type, status: 'IDENTIDADE_INCOMPATIVEL', score: 0, reason: proofCheck.reason });
      continue;
    }
    if (proofCheck.futureDateInvalid) {
      hasIntegrityOrIdentityFailure = true;
      uncertainties.push(proofCheck.reason);
      sourceDetails.push({ id: src?.id || null, type, status: 'DATA_FUTURA_INVALIDA', score: 0, reason: proofCheck.reason });
      continue;
    }
    if (proofCheck.domainMismatch) {
      hasIntegrityOrIdentityFailure = true;
      uncertainties.push(proofCheck.reason);
      sourceDetails.push({ id: src?.id || null, type, status: 'DIVERGENCIA_DOMINIO', score: 0, reason: proofCheck.reason });
      continue;
    }

    if (proofCheck.attestation && typeof proofCheck.attestation === 'object') {
      const attKey = JSON.stringify(proofCheck.attestation);
      const binding = {
        sha256: proofCheck.declaredSha256 || '',
        documentIdentity: proofCheck.declaredIdentity || '',
      };
      const prevBinding = seenAttestations.get(attKey);
      if (
        prevBinding &&
        (prevBinding.sha256 !== binding.sha256 || prevBinding.documentIdentity !== binding.documentIdentity)
      ) {
        hasIntegrityOrIdentityFailure = true;
        const reuseReason = `Atestação de origem reutilizada em documento diferente para "${src?.id || 'sem_id'}"`;
        uncertainties.push(reuseReason);
        sourceDetails.push({ id: src?.id || null, type, status: 'ATESTACAO_REUTILIZADA', score: 0, reason: reuseReason });
        continue;
      }
      seenAttestations.set(attKey, binding);
    }

    if (proofCheck.integrityValid) {
      hasByteIntegrity = true;
    }
    if (proofCheck.provenanceVerified) {
      hasProvenance = true;
    }
    if (proofCheck.authenticityVerified) {
      hasAuthenticOrigin = true;
    }

    if (!TECHNICAL_SOURCE_TYPES.has(type)) {
      sourceDetails.push({ id: src?.id || null, type, status: 'NAO_TECNICA', score: 0 });
      continue;
    }

    if (supportsText.length < 10 || VAGUE_SUPPORTS_PATTERN.test(supportsText)) {
      uncertainties.push(`Fonte "${src?.id || type}" com supports vazio ou puramente genérico`);
      sourceDetails.push({ id: src?.id || null, type, status: 'SUPPORTS_INSUFICIENTE', score: 0 });
      continue;
    }

    const coherence = checkSourceTopicCoherence(opportunity, src);
    if (coherence.status === 'NAO_RELACIONADA' || coherence.status === 'CONFLITO_TENSAO' || coherence.status === 'MODELO_DIFERENTE') {
      hasUnrelatedOrMismatch = true;
      uncertainties.push(coherence.reason);
      sourceDetails.push({ id: src?.id || null, type, status: coherence.status, score: 0, reason: coherence.reason });
      continue;
    }

    if (status !== 'verified' && status !== 'documented' && status !== 'available') {
      uncertainties.push(`Fonte "${src?.id}" com status não verificado (${status})`);
      sourceDetails.push({ id: src?.id || null, type, status: 'NAO_VERIFICADA', score: 2 });
      bestTechnicalScore = Math.max(bestTechnicalScore, 2);
      continue;
    }

    const freshness = evaluateSourceFreshness(src, referenceDate);
    if (freshness.invalid) {
      uncertainties.push(freshness.reason);
      sourceDetails.push({ id: src?.id || null, type, status: freshness.status, score: 0, reason: freshness.reason });
      continue;
    }
    if (freshness.penalty > 0) {
      uncertainties.push(freshness.reason);
    }

    const isVerifiedWithProof = status === 'verified' && !proofCheck.unsubstantiatedVerified;
    let baseScore = isVerifiedWithProof ? 15 : 12;
    baseScore = Math.max(4, baseScore - freshness.penalty);

    if (proofCheck.unsubstantiatedVerified) {
      baseScore = Math.min(baseScore, 8);
      uncertainties.push(proofCheck.reason);
    }

    if (coherence.status === 'PENDENTE_REVISAO' || coherence.status === 'GENERICA_CATEGORIA') {
      hasPendingCoherenceReview = true;
      baseScore = Math.min(baseScore, 8);
      uncertainties.push(coherence.reason);
    } else {
      hasCoherentTechnicalSource = true;
      if (isVerifiedWithProof && freshness.penalty === 0) {
        hasVerifiedAndCurrent = true;
      }
    }

    if (src.coverage === 'partial' && requiredClaims.length === 0) {
      hasExplicitPartialFlag = true;
      baseScore = Math.min(baseScore, 10);
      uncertainties.push('Fonte declarada como parcial sem matriz completa de afirmações');
    }

    // Confronta `supports` com o conteúdo documental real quando disponível (detecção de negação/contradição)
    if (proofCheck.textContent && hasNegationContradiction(supportsText, proofCheck.textContent)) {
      hasContradiction = true;
      hasIntegrityOrIdentityFailure = true;
      const contradictionReason = `Conteúdo documental da fonte "${src?.id || 'sem_id'}" contradiz o texto declarado em supports`;
      uncertainties.push(contradictionReason);
      sourceDetails.push({
        id: src?.id || null,
        type,
        status: 'CONTRADICAO_DOCUMENTAL',
        freshness: freshness.status,
        supports: supportsText,
        score: 0,
        reason: contradictionReason,
      });
      continue;
    }

    // Agrega cobertura somente de fontes válidas e coerentes, confrontando `supports` e conteúdo documental real
    let claimContradiction = false;
    if (requiredClaims.length > 0 && coherence.status === 'COERENTE') {
      const declaredCovers = Array.isArray(src.coversClaims) ? src.coversClaims : [];
      for (const claim of requiredClaims) {
        if (!declaredCovers.includes(claim.id)) continue;
        const claimEval = claimSupportedByText(claim, supportsText, proofCheck.textContent);
        if (claimEval.contradicted) {
          claimContradiction = true;
          uncertainties.push(claimEval.reason);
        } else if (claimEval.supported) {
          coveredClaimIds.add(claim.id);
        }
      }
    }

    if (claimContradiction) {
      hasContradiction = true;
      hasIntegrityOrIdentityFailure = true;
      sourceDetails.push({
        id: src?.id || null,
        type,
        status: 'CONTRADICAO_DOCUMENTAL',
        freshness: freshness.status,
        supports: supportsText,
        score: 0,
      });
      continue;
    }

    bestTechnicalScore = Math.max(bestTechnicalScore, baseScore);
    sourceDetails.push({
      id: src?.id || null,
      type,
      status: coherence.status !== 'COERENTE'
        ? coherence.status
        : (proofCheck.unsubstantiatedVerified ? 'REFERENCIA_NAO_VERIFICADA' : status.toUpperCase()),
      freshness: freshness.status,
      supports: supportsText,
      score: baseScore,
    });
  }

  const allClaimsCovered = requiredClaims.length === 0 || coveredClaimIds.size === requiredClaims.length;
  const hasPartialClaimCoverage = (requiredClaims.length > 0 && !allClaimsCovered && coveredClaimIds.size > 0) || hasExplicitPartialFlag;
  const hasZeroClaimCoverage = requiredClaims.length > 0 && coveredClaimIds.size === 0 && hasCoherentTechnicalSource;

  if (hasPartialClaimCoverage) {
    bestTechnicalScore = Math.min(bestTechnicalScore, 10);
    uncertainties.push(`Cobertura parcial de afirmações (${coveredClaimIds.size}/${requiredClaims.length})`);
  } else if (hasZeroClaimCoverage) {
    bestTechnicalScore = Math.min(bestTechnicalScore, 6);
    uncertainties.push(`Nenhuma afirmação obrigatória comprovada no texto de supports e conteúdo documental (0/${requiredClaims.length})`);
  }

  let evidenceQuality = 'INSUFICIENTE';
  if (hasVerifiedAndCurrent && allClaimsCovered && !hasExplicitPartialFlag && !hasPendingCoherenceReview && uncertainties.length === 0) {
    evidenceQuality = 'VERIFICADA';
  } else if (hasCoherentTechnicalSource && allClaimsCovered && !hasExplicitPartialFlag && bestTechnicalScore >= 10 && !hasZeroClaimCoverage) {
    evidenceQuality = 'DOCUMENTAL_DISPONIVEL';
  } else if (hasCoherentTechnicalSource && (hasPartialClaimCoverage || uncertainties.length > 0)) {
    evidenceQuality = 'PARCIAL';
  } else if (hasPendingCoherenceReview) {
    evidenceQuality = 'PENDENTE_REVISAO';
  } else if ((hasIntegrityOrIdentityFailure || hasContradiction) && bestTechnicalScore === 0) {
    evidenceQuality = 'INTEGRIDADE_INVALIDA';
  } else if (hasUnavailableSource && bestTechnicalScore === 0) {
    evidenceQuality = 'FONTE_INDISPONIVEL';
  } else if (hasUnrelatedOrMismatch && bestTechnicalScore === 0) {
    evidenceQuality = 'NAO_RELACIONADA';
  } else if (sources.some(s => s?.type === 'unverified_reference')) {
    evidenceQuality = 'REFERENCIA_NAO_VERIFICADA';
    bestTechnicalScore = Math.max(bestTechnicalScore, 2);
  } else if (sources.some(s => s?.type === 'calendar_entry' || s?.type === 'inventory_audit')) {
    evidenceQuality = 'HIPOTESE_EDITORIAL';
  }

  const sourceScoreReason = uncertainties.length > 0
    ? uncertainties.join('; ')
    : `Evidência ${evidenceQuality} com coerência e atualidade confirmadas`;

  return cloneSanitizedValue({
    evidenceQuality,
    sourceScore: bestTechnicalScore,
    sourceScoreReason,
    hasVerifiedOrDocumentedTechnicalSource:
      evidenceQuality === 'VERIFICADA' || evidenceQuality === 'DOCUMENTAL_DISPONIVEL' || evidenceQuality === 'PARCIAL',
    hasSufficientEvidence: evidenceQuality === 'VERIFICADA' || evidenceQuality === 'DOCUMENTAL_DISPONIVEL',
    sourceDetails,
    uncertainties,
    claimCoverage: requiredClaims.length > 0
      ? { required: requiredClaims.length, covered: coveredClaimIds.size, complete: allClaimsCovered }
      : null,
    validationLevels: {
      identification: hasIdentifiedSource,
      integrity: hasByteIntegrity && !hasIntegrityOrIdentityFailure,
      provenance: hasProvenance && !hasIntegrityOrIdentityFailure,
      authenticity: hasAuthenticOrigin && !hasIntegrityOrIdentityFailure,
      editorialSupport: hasCoherentTechnicalSource && allClaimsCovered && !hasContradiction,
      semanticMethod: 'heuristic_lexical_overlap_with_negation_check',
    },
  });
}

/**
 * Avalia e classifica uma oportunidade editorial (Evergreen ou Sazonal).
 */
export function scoreEditorialOpportunity(opportunity, options = {}) {
  const weights = { ...DEFAULT_SCORE_WEIGHTS, ...(options.weights || {}) };
  const forbidden = detectForbiddenCommissionInfluence(opportunity);

  if (forbidden.length > 0) {
    throw new Error(
      `Regra editorial violada: campos comerciais/comissão não podem influenciar a pontuação (${forbidden.join(', ')})`
    );
  }

  const overlap = opportunity.inventoryOverlap || {
    duplicityRisk: 'NONE',
    duplicationType: 'TEMAS_DIFERENTES',
    maxSimilarity: 0,
    relatedArticles: [],
    exactOrNearDuplicate: false,
    updateCandidate: null,
  };

  const referenceDate = options.referenceDate || new Date();
  const sourceEval = evaluateTypedSources(opportunity, referenceDate, options);
  const hasReaderNeed = Boolean(opportunity.readerNeed && opportunity.readerNeed.trim().length >= 10);
  const hasKeywords = Array.isArray(opportunity.keywords) && opportunity.keywords.length > 0;
  const associatedProducts = Array.isArray(options.associatedProducts) ? options.associatedProducts : [];
  const hasCompatibleProduct = associatedProducts.length > 0;
  const requiresExternalProof = opportunity.requiresExternalProof !== false;

  const consumerUtility = hasReaderNeed ? weights.consumerUtility : 6;
  const needClarity = opportunity.topic && opportunity.topic.length >= 20 ? weights.needClarity : 7;
  const searchIntent = hasKeywords ? weights.searchIntent : 4;

  let differentiation = weights.differentiation;
  if (overlap.duplicityRisk === 'HIGH') differentiation = 2;
  else if (overlap.duplicityRisk === 'MEDIUM') differentiation = 5;

  const sourceQuality = sourceEval.sourceScore;

  let calendarFit = weights.calendarFit;
  const phase = opportunity.seasonalContext?.phase || 'INACTIVE';
  const isPastEvent = Boolean(opportunity.seasonalContext?.isPastEvent);

  if (opportunity.type === 'SAZONAL') {
    if (isPastEvent || phase === 'POST_EVENT' || phase === 'INACTIVE') {
      calendarFit = 0;
    } else if (phase === 'PRODUCTION') {
      calendarFit = weights.calendarFit;
    } else if (phase === 'IN_SEASON' || phase === 'PLANNING') {
      calendarFit = 7;
    } else if (phase === 'DISTRIBUTION') {
      calendarFit = 6;
    } else if (phase === 'DISCOVERY') {
      calendarFit = 4;
    } else if (phase === 'MONITORING') {
      calendarFit = 2;
    }
  }

  const evergreenLongevity = opportunity.type === 'EVERGREEN'
    ? weights.evergreenLongevity
    : (opportunity.recommendedFormat === 'guia_educativo' || opportunity.recommendedFormat === 'guia_seguranca' ? 8 : 5);

  const naturalProductFit = (opportunity.requiresProduct === true && !hasCompatibleProduct)
    ? 4
    : weights.naturalProductFit;

  const dimensions = {
    consumerUtility: { score: consumerUtility, max: weights.consumerUtility, reason: hasReaderNeed ? 'Necessidade prática do leitor bem definida' : 'Necessidade pouco especificada' },
    needClarity: { score: needClarity, max: weights.needClarity, reason: 'Escopo editorial delimitado' },
    searchIntent: { score: searchIntent, max: weights.searchIntent, reason: hasKeywords ? 'Palavras-chave informacionais mapeadas' : 'Sem palavras-chave mapeadas' },
    differentiation: { score: differentiation, max: weights.differentiation, reason: `Duplicidade: ${overlap.duplicationType || overlap.duplicityRisk}` },
    sourceQuality: { score: sourceQuality, max: weights.sourceQuality, reason: sourceEval.sourceScoreReason },
    calendarFit: { score: calendarFit, max: weights.calendarFit, reason: opportunity.type === 'SAZONAL' ? `Fase sazonal: ${phase}` : 'Demanda contínua (Evergreen)' },
    evergreenLongevity: { score: evergreenLongevity, max: weights.evergreenLongevity, reason: opportunity.type === 'EVERGREEN' ? 'Conteúdo permanente útil por vários anos' : 'Reaproveitável entre ciclos anuais' },
    naturalProductFit: { score: naturalProductFit, max: weights.naturalProductFit, reason: hasCompatibleProduct ? 'Produtos compatíveis disponíveis' : 'Conteúdo útil independente de produto afiliado' },
  };

  const editorialPotential = Object.values(dimensions).reduce((acc, d) => acc + d.score, 0);

  const publicationReadiness = {
    readyForPublication: false,
    requiresHumanReview: Boolean(opportunity.requiresHumanReview || opportunity.pillar === 'saude'),
    blockers: [
      'modo_dry_run_ativo',
      ...(!sourceEval.hasSufficientEvidence && requiresExternalProof ? ['evidencia_tecnica_pendente_ou_parcial'] : []),
      ...(opportunity.requiresHumanReview || opportunity.pillar === 'saude' ? ['revisao_humana_obrigatoria_saude_seguranca'] : []),
    ],
  };

  let classification = 'MONITORAR';
  let nextAction = 'Coletar evidências técnicas verificáveis e coerentes antes de produzir.';

  if (overlap.exactOrNearDuplicate && !overlap.updateCandidate) {
    classification = 'REJEITAR';
    nextAction = `Duplicidade (${overlap.duplicationType}) com "${overlap.relatedArticles?.[0]?.slug}"; não criar nova URL.`;
  } else if (opportunity.recommendedFormat === 'revisao_evergreen' || opportunity.reviewAction === 'REVISAR') {
    classification = 'REVISAR';
    const target = overlap.relatedArticles?.[0];
    nextAction = `Revisar manualmente "${target?.url || target?.slug}" antes de decidir por atualização.`;
  } else if (overlap.updateCandidate || opportunity.recommendedFormat === 'atualizacao_evergreen') {
    classification = 'ATUALIZAR';
    const target = overlap.updateCandidate || overlap.relatedArticles?.[0];
    nextAction = `Corrigir o artigo existente "${target?.url || target?.slug}" preservando a URL original.`;
  } else if (opportunity.type === 'SAZONAL') {
    if (isPastEvent || phase === 'POST_EVENT' || phase === 'INACTIVE') {
      classification = 'REJEITAR';
      nextAction = 'Evento encerrado ou fora de janela: bloquear produção preparatória; avaliar reaproveitamento ou arquivamento.';
    } else if (phase === 'IN_SEASON') {
      classification = 'MONITORAR';
      nextAction = 'Estação em curso: priorizar guias evergreen e seleções ativas; não iniciar produção preparatória tardia.';
    } else if (phase === 'MONITORING' || phase === 'DISTRIBUTION' || phase === 'DISCOVERY' || phase === 'PLANNING') {
      classification = 'MONITORAR';
      nextAction = `Janela ${phase}: ${phase === 'DISTRIBUTION' ? 'distribuir e revisar conteúdos prontos' : 'planejar e levantar fontes técnicas'}.`;
    } else if (phase === 'PRODUCTION') {
      if (sourceEval.hasSufficientEvidence && editorialPotential >= 75) {
        classification = 'PRODUZIR';
        nextAction = 'Janela PRODUCTION com fontes coerentes e atuais: gerar briefing para elaboração editorial.';
      } else {
        classification = 'MONITORAR';
        nextAction = 'Janela PRODUCTION aguardando fontes técnicas suficientes e coerentes.';
      }
    }
  } else {
    if (requiresExternalProof && !sourceEval.hasSufficientEvidence) {
      classification = (
        sourceEval.evidenceQuality === 'NAO_RELACIONADA' ||
        sourceEval.evidenceQuality === 'INTEGRIDADE_INVALIDA' ||
        editorialPotential < 50
      )
        ? 'REJEITAR'
        : 'MONITORAR';
      nextAction = classification === 'REJEITAR'
        ? `Fonte incompatível ou insuficiente (${sourceEval.sourceScoreReason}).`
        : `Aguardando evidência completa/coerente (${sourceEval.sourceScoreReason}).`;
    } else if (editorialPotential >= 75) {
      classification = 'PRODUZIR';
      nextAction = publicationReadiness.requiresHumanReview
        ? 'Gerar briefing para pesquisa e submeter à revisão humana obrigatória antes de publicar.'
        : 'Gerar briefing editorial para elaboração e revisão humana em staging/PR.';
    } else if (editorialPotential < 55) {
      classification = 'REJEITAR';
      nextAction = 'Pontuação editorial insuficiente para justificar produção.';
    }
  }

  const trustEvaluation = isTrustEvaluationEnabled(options)
    ? evaluateOpportunityTrust(opportunity, { ...options, referenceDate })
    : null;

  return cloneSanitizedValue({
    opportunityId: opportunity.id,
    title: opportunity.title,
    type: opportunity.type,
    pillar: opportunity.pillar,
    readerNeed: opportunity.readerNeed,
    recommendedFormat: opportunity.recommendedFormat,
    justification: opportunity.justification,
    relatedArticles: overlap.relatedArticles || [],
    duplicityRisk: overlap.duplicityRisk,
    duplicationType: overlap.duplicationType,
    availableEvidence: opportunity.availableEvidence || [],
    sources: opportunity.sources || [],
    sourceDetails: sourceEval.sourceDetails,
    sourceUncertainties: sourceEval.uncertainties,
    claimCoverage: sourceEval.claimCoverage,
    validationLevels: sourceEval.validationLevels,
    unknowns: opportunity.unknowns || [],
    signalClassification: opportunity.signalClassification,
    trendProven: Boolean(opportunity.trendProven),
    marketplaceContext: {
      marketplaceUnavailable: Boolean(options.marketplaceUnavailable),
      associatedProductsCount: associatedProducts.length,
      independentOfAffiliate: true,
    },
    score: editorialPotential,
    editorialPotential,
    evidenceQuality: sourceEval.evidenceQuality,
    calendarFit: opportunity.type === 'SAZONAL' ? phase : 'CONTINUO',
    publicationReadiness,
    dimensions,
    assessments: {
      editorialPotential,
      evidenceQuality: sourceEval.evidenceQuality,
      duplicationRisk: overlap.duplicityRisk,
      calendarFit: opportunity.type === 'SAZONAL' ? phase : 'CONTINUO',
      publicationReadiness,
    },
    classification,
    nextAction,
    ...(trustEvaluation ? { trustEvaluation } : {}),
  });
}
