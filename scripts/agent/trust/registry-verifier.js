/**
 * registry-verifier.js — Verificador de Manifesto Ed25519 e Aprovação Granular
 * AchadoCerto.VIP — Etapa 4B.22
 *
 * Responsabilidade:
 *  - Verificar assinatura Ed25519 do manifesto usando exclusivamente chaves públicas.
 *  - Rejeitar chaves revogadas e proteger contra rollback via estado externo.
 *  - Validar aprovação granular por documento (nunca por domínio amplo).
 *
 * Nota de segurança:
 *  - A assinatura Ed25519 comprova exclusivamente a integridade e aprovação interna pelo mantenedor,
 *    NUNCA a autoria original por fabricante ou órgão público externo.
 */

import crypto from 'crypto';
import {
  isValidSha256,
  validateManifestHeader,
  validateRegistryEntry,
} from './schemas.js';
import { verifyAndAdvanceRollbackState } from './rollback-state.js';

class CanonicalizationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CanonicalizationError';
    this.code = 'CANONICALIZATION_KEY_COLLISION';
  }
}

function sortKeysDeep(value) {
  if (typeof value === 'string') return value.normalize('NFC');
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const sorted = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      const normalizedKey = key.normalize('NFC');
      if (Object.prototype.hasOwnProperty.call(sorted, normalizedKey)) {
        throw new CanonicalizationError(
          `Colisão de chaves após normalização Unicode NFC ("${normalizedKey}")`
        );
      }
      sorted[normalizedKey] = sortKeysDeep(value[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Serialização canônica determinística do manifesto (excluindo `signature`).
 */
export function canonicalizeManifestPayload(manifest) {
  const { signature: _ignored, ...rest } = manifest || {};
  return JSON.stringify(sortKeysDeep(rest));
}

/**
 * Função auxiliar de assinatura Ed25519 para uso exclusivo em procedimento manual do mantenedor
 * ou com pares de chaves descartáveis em testes automatizados.
 */
export function signManifestWithPrivateKey(manifestWithoutSignature, privateKeyPem) {
  const withAlg = {
    ...manifestWithoutSignature,
    signatureAlgorithm: 'Ed25519',
  };
  const canonical = canonicalizeManifestPayload(withAlg);
  const sig = crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKeyPem);
  return {
    ...withAlg,
    signature: sig.toString('base64'),
  };
}

/**
 * Verifica integridade, assinatura Ed25519, revogação de chave e proteção anti-rollback do manifesto.
 */
export function verifyManifest(manifest, {
  publicKeys = [],
  rollbackStatePath,
  revokedKeyIds = [],
} = {}) {
  const headerCheck = validateManifestHeader(manifest);
  if (!headerCheck.valid) {
    return { valid: false, code: headerCheck.code, errors: headerCheck.errors };
  }

  const entryErrors = [];
  const seenEntryIds = new Set();
  const seenDocIds = new Set();
  for (let i = 0; i < manifest.entries.length; i++) {
    const entry = manifest.entries[i];
    const check = validateRegistryEntry(entry);
    if (!check.valid) {
      entryErrors.push(`entries[${i}]: ${check.errors.join('; ')}`);
    } else if (seenEntryIds.has(entry.registryEntryId)) {
      entryErrors.push(`entries[${i}]: registryEntryId duplicado (${entry.registryEntryId})`);
    } else if (seenDocIds.has(entry.documentId)) {
      entryErrors.push(`entries[${i}]: documentId duplicado no manifesto (${entry.documentId})`);
    } else {
      seenEntryIds.add(entry.registryEntryId);
      seenDocIds.add(entry.documentId);
    }
  }
  if (entryErrors.length > 0) {
    return { valid: false, code: 'REGISTRY_ENTRIES_INVALID', errors: entryErrors };
  }

  const allRevokedKeys = new Set([
    ...(Array.isArray(manifest.revokedKeyIds) ? manifest.revokedKeyIds : []),
    ...(Array.isArray(revokedKeyIds) ? revokedKeyIds : []),
  ]);
  if (allRevokedKeys.has(manifest.keyId)) {
    return {
      valid: false,
      code: 'KEY_REVOKED',
      errors: [`Chave "${manifest.keyId}" está revogada`],
    };
  }

  const keyRecord = Array.isArray(publicKeys)
    ? publicKeys.find(k => k && k.keyId === manifest.keyId)
    : null;

  if (!keyRecord || !keyRecord.publicKeyPem) {
    return {
      valid: false,
      code: 'PUBLIC_KEY_NOT_FOUND',
      errors: [`Chave pública "${manifest.keyId}" não encontrada`],
    };
  }
  if (keyRecord.status === 'revoked') {
    return {
      valid: false,
      code: 'KEY_REVOKED',
      errors: [`Chave pública "${manifest.keyId}" marcada como revogada`],
    };
  }
  if (!Number.isInteger(keyRecord.keyVersion) || keyRecord.keyVersion !== manifest.keyVersion) {
    return {
      valid: false,
      code: 'KEY_VERSION_MISMATCH',
      errors: [`Versão da chave divergente ou ausente (${manifest.keyVersion} vs ${String(keyRecord.keyVersion)})`],
    };
  }

  let signatureOk = false;
  try {
    const canonical = canonicalizeManifestPayload(manifest);
    signatureOk = crypto.verify(
      null,
      Buffer.from(canonical, 'utf8'),
      keyRecord.publicKeyPem,
      Buffer.from(manifest.signature, 'base64')
    );
  } catch (err) {
    if (err instanceof CanonicalizationError) {
      return {
        valid: false,
        code: err.code,
        errors: [err.message],
      };
    }
    signatureOk = false;
  }

  if (!signatureOk) {
    return {
      valid: false,
      code: 'INVALID_SIGNATURE',
      errors: ['Assinatura Ed25519 do manifesto inválida ou manifesto adulterado'],
    };
  }

  const rollbackCheck = verifyAndAdvanceRollbackState(rollbackStatePath, manifest);
  if (!rollbackCheck.ok) {
    return {
      valid: false,
      code: rollbackCheck.code,
      errors: [rollbackCheck.reason],
    };
  }

  return {
    valid: true,
    code: 'MANIFEST_VERIFIED',
    errors: [],
    manifestVersion: manifest.manifestVersion,
    keyId: manifest.keyId,
    internalApprovalOnly: true,
  };
}

/**
 * Busca aprovação granular para um documento específico dentro de um manifesto já verificado.
 */
export function resolveGranularDocumentApproval(manifest, doc) {
  if (!manifest || !Array.isArray(manifest.entries)) {
    return { approved: false, code: 'MANIFEST_MISSING', reason: 'Manifesto ausente' };
  }
  if (!doc || typeof doc !== 'object') {
    return { approved: false, code: 'DOCUMENT_INVALID', reason: 'Documento inválido' };
  }

  const matches = manifest.entries.filter(e => e.documentId === doc.documentId);
  if (matches.length === 0) {
    return {
      approved: false,
      code: 'DOCUMENT_NOT_APPROVED',
      reason: `Documento "${doc.documentId}" não possui aprovação granular no manifesto`,
    };
  }
  if (matches.length > 1) {
    const hasRevoked = matches.some(e => e.status === 'revoked');
    return {
      approved: false,
      code: hasRevoked ? 'DOCUMENT_REVOKED' : 'DUPLICATE_DOCUMENT_ID',
      reason: `Múltiplas entradas conflitantes para "${doc.documentId}" no manifesto`,
    };
  }
  const entry = matches[0];

  if (entry.status === 'revoked') {
    return {
      approved: false,
      code: 'DOCUMENT_REVOKED',
      reason: `Documento "${doc.documentId}" revogado: ${entry.revocationReason || 'sem motivo'}`,
      entry,
    };
  }

  if (entry.status === 'superseded') {
    return {
      approved: false,
      code: 'DOCUMENT_SUPERSEDED',
      reason: `Documento "${doc.documentId}" substituído por "${entry.supersededByRegistryEntryId}"`,
      entry,
    };
  }

  if (entry.status !== 'approved') {
    return {
      approved: false,
      code: 'DOCUMENT_NOT_APPROVED',
      reason: `Documento "${doc.documentId}" com status "${entry.status}"`,
      entry,
    };
  }

  const docSha = String(doc.sha256 || '').trim().toLowerCase();
  if (!isValidSha256(docSha) || docSha !== String(entry.expectedSha256).trim().toLowerCase()) {
    return {
      approved: false,
      code: 'HASH_MISMATCH',
      reason: `SHA-256 do documento "${doc.documentId}" diverge do manifesto aprovado`,
      entry,
    };
  }

  if (doc.documentIdentity !== entry.documentIdentity || doc.documentVersion !== entry.documentVersion) {
    return {
      approved: false,
      code: 'DOCUMENT_IDENTITY_MISMATCH',
      reason: `Identidade/versão de "${doc.documentId}" diverge do manifesto aprovado`,
      entry,
    };
  }

  return {
    approved: true,
    code: 'APPROVED',
    entry,
  };
}
