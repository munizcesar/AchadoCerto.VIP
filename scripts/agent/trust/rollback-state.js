/**
 * rollback-state.js — Estado Externo Monotônico Anti-Rollback Endurecido
 * AchadoCerto.VIP — Etapa 4B.22.2
 *
 * Responsabilidade:
 *  - Persistir `minAcceptedManifestVersion` fora do manifesto assinado.
 *  - Rejeitar symlinks e arquivos não regulares.
 *  - Garantir exclusão mútua via lockfile exclusivo (`wx`) e escrita atômica com `fsync`.
 *  - Impedir downgrade silencioso ou por mera declaração de `operatorReason`.
 *
 * Limitação conhecida:
 *  - Protege contra falhas acidentais, concorrência local e replay de manifestos antigos assinados,
 *    mas NÃO protege contra adulteração direta do sistema de arquivos por administrador ou invasor
 *    com controle total do host.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { isNonEmptyString } from './schemas.js';

function computeStateChecksum({ manifestId, minAcceptedManifestVersion, updatedAt }) {
  const canonical = JSON.stringify({ manifestId, minAcceptedManifestVersion, updatedAt });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function assertNotSymlink(targetPath, fileSystem = fs) {
  if (!fileSystem.existsSync(targetPath)) return { ok: true };
  const stat = fileSystem.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    return {
      ok: false,
      code: 'ROLLBACK_SYMLINK_BLOCKED',
      reason: `Symlink não permitido no estado anti-rollback (${targetPath})`,
    };
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      code: 'ROLLBACK_NOT_REGULAR_FILE',
      reason: `Caminho de estado não é arquivo regular (${targetPath})`,
    };
  }
  return { ok: true };
}

function withExclusiveLock(statePath, fn, fileSystem = fs) {
  const dir = path.dirname(statePath);
  fileSystem.mkdirSync(dir, { recursive: true });
  const lockPath = `${statePath}.lock`;
  let lockFd;
  try {
    lockFd = fileSystem.openSync(lockPath, 'wx');
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return {
        ok: false,
        code: 'ROLLBACK_LOCK_CONTENTION',
        reason: `Atualização concorrente bloqueada por lock ativo (${lockPath})`,
      };
    }
    return {
      ok: false,
      code: 'ROLLBACK_LOCK_ERROR',
      reason: `Erro ao adquirir lock anti-rollback: ${err.message}`,
    };
  }

  try {
    return fn();
  } finally {
    try {
      fileSystem.closeSync(lockFd);
    } catch {
      // ignora erro de fechamento no cleanup
    }
    try {
      if (fileSystem.existsSync(lockPath)) fileSystem.unlinkSync(lockPath);
    } catch {
      // ignora erro de remoção no cleanup
    }
  }
}

function writeAtomicJson(targetPath, payload, fileSystem = fs) {
  const dir = path.dirname(targetPath);
  fileSystem.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const content = JSON.stringify(payload, null, 2);

  let fd = null;
  try {
    fd = fileSystem.openSync(tmpPath, 'w');
    fileSystem.writeSync(fd, content, 0, 'utf8');
    if (typeof fileSystem.fsyncSync === 'function') {
      fileSystem.fsyncSync(fd);
    }
    fileSystem.closeSync(fd);
    fd = null;
    fileSystem.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try { fileSystem.closeSync(fd); } catch { /* cleanup */ }
    }
    try {
      if (fileSystem.existsSync(tmpPath)) fileSystem.unlinkSync(tmpPath);
    } catch { /* cleanup */ }
    throw err;
  }
}

/**
 * Inicializa o estado anti-rollback em um caminho novo (falha se já existir ou for symlink).
 */
export function initializeRollbackState(statePath, { manifestId, minAcceptedManifestVersion }, fileSystem = fs) {
  if (!isNonEmptyString(statePath) || !isNonEmptyString(manifestId)) {
    return { ok: false, code: 'ROLLBACK_STATE_INVALID_ARGS', reason: 'statePath e manifestId são obrigatórios' };
  }
  if (!Number.isInteger(minAcceptedManifestVersion) || minAcceptedManifestVersion < 1) {
    return { ok: false, code: 'ROLLBACK_STATE_INVALID_ARGS', reason: 'minAcceptedManifestVersion deve ser inteiro >= 1' };
  }

  return withExclusiveLock(statePath, () => {
    const symCheck = assertNotSymlink(statePath, fileSystem);
    if (!symCheck.ok) return symCheck;
    if (fileSystem.existsSync(statePath)) {
      return { ok: false, code: 'ROLLBACK_STATE_ALREADY_EXISTS', reason: `Estado anti-rollback já existe em ${statePath}` };
    }

    const updatedAt = new Date().toISOString();
    const payload = {
      manifestId,
      minAcceptedManifestVersion,
      updatedAt,
      stateChecksum: computeStateChecksum({ manifestId, minAcceptedManifestVersion, updatedAt }),
    };
    try {
      writeAtomicJson(statePath, payload, fileSystem);
      return { ok: true, code: 'OK', state: payload };
    } catch (err) {
      return { ok: false, code: 'ROLLBACK_WRITE_FAILED', reason: `Falha na escrita atômica: ${err.message}` };
    }
  }, fileSystem);
}

/**
 * Lê e valida a integridade do estado anti-rollback externo (rejeitando symlinks).
 */
export function readRollbackState(statePath, fileSystem = fs) {
  if (!isNonEmptyString(statePath) || !fileSystem.existsSync(statePath)) {
    return {
      ok: false,
      code: 'ROLLBACK_STATE_MISSING',
      reason: `Estado anti-rollback ausente (${statePath || 'caminho vazio'})`,
    };
  }

  const symCheck = assertNotSymlink(statePath, fileSystem);
  if (!symCheck.ok) return symCheck;

  try {
    const raw = fileSystem.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !isNonEmptyString(parsed.manifestId) ||
      !Number.isInteger(parsed.minAcceptedManifestVersion) ||
      parsed.minAcceptedManifestVersion < 1 ||
      !isNonEmptyString(parsed.updatedAt) ||
      !isNonEmptyString(parsed.stateChecksum)
    ) {
      return {
        ok: false,
        code: 'ROLLBACK_STATE_CORRUPTED',
        reason: 'Estrutura do estado anti-rollback inválida ou incompleta',
      };
    }

    const expectedChecksum = computeStateChecksum({
      manifestId: parsed.manifestId,
      minAcceptedManifestVersion: parsed.minAcceptedManifestVersion,
      updatedAt: parsed.updatedAt,
    });
    if (parsed.stateChecksum !== expectedChecksum) {
      return {
        ok: false,
        code: 'ROLLBACK_STATE_CORRUPTED',
        reason: 'Checksum do estado anti-rollback divergente (possível corrupção ou adulteração)',
      };
    }

    return { ok: true, code: 'OK', state: parsed };
  } catch (err) {
    return {
      ok: false,
      code: 'ROLLBACK_STATE_CORRUPTED',
      reason: `Falha ao ler estado anti-rollback: ${err.message}`,
    };
  }
}

/**
 * Verifica a versão do manifesto contra o estado externo sob exclusão mútua e avança monotonicamente.
 */
export function verifyAndAdvanceRollbackState(statePath, manifest, fileSystem = fs) {
  if (!isNonEmptyString(statePath)) {
    return { ok: false, code: 'ROLLBACK_STATE_MISSING', reason: 'statePath ausente' };
  }
  const symCheck = assertNotSymlink(statePath, fileSystem);
  if (!symCheck.ok) return symCheck;

  return withExclusiveLock(statePath, () => {
    const current = readRollbackState(statePath, fileSystem);
    if (!current.ok) return current;

    if (current.state.manifestId !== manifest.manifestId) {
      return {
        ok: false,
        code: 'ROLLBACK_MANIFEST_ID_MISMATCH',
        reason: `manifestId divergente do estado externo (${manifest.manifestId} vs ${current.state.manifestId})`,
      };
    }

    const minAllowed = Math.max(
      current.state.minAcceptedManifestVersion,
      manifest.minAcceptedManifestVersion
    );

    if (manifest.manifestVersion < minAllowed) {
      return {
        ok: false,
        code: 'ROLLBACK_REJECTED',
        reason: `Versão do manifesto (${manifest.manifestVersion}) inferior à mínima aceita (${minAllowed})`,
      };
    }

    if (manifest.manifestVersion > current.state.minAcceptedManifestVersion) {
      const updatedAt = new Date().toISOString();
      const nextState = {
        manifestId: current.state.manifestId,
        minAcceptedManifestVersion: manifest.manifestVersion,
        updatedAt,
        stateChecksum: computeStateChecksum({
          manifestId: current.state.manifestId,
          minAcceptedManifestVersion: manifest.manifestVersion,
          updatedAt,
        }),
      };
      try {
        writeAtomicJson(statePath, nextState, fileSystem);
        return { ok: true, code: 'OK', state: nextState, advanced: true };
      } catch (err) {
        return { ok: false, code: 'ROLLBACK_WRITE_FAILED', reason: `Falha na escrita atômica: ${err.message}` };
      }
    }

    return { ok: true, code: 'OK', state: current.state, advanced: false };
  }, fileSystem);
}

function canonicalizeRecoveryReference(ref) {
  return JSON.stringify({
    issuedAt: ref.issuedAt,
    keyId: ref.keyId,
    keyVersion: ref.keyVersion,
    manifestId: ref.manifestId,
    trustedMinVersion: ref.trustedMinVersion,
  });
}

/**
 * Auxiliar para procedimento administrativo manual (ou fixtures de teste) assinar
 * uma referência externa de recuperação com Ed25519.
 */
export function signRecoveryReference(refWithoutSig, privateKeyPem) {
  const canonical = canonicalizeRecoveryReference(refWithoutSig);
  const sig = crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKeyPem);
  return { ...refWithoutSig, signature: sig.toString('base64') };
}

function verifyRecoveryReference(ref, expectedManifestId, publicKeys, revokedKeyIds) {
  if (
    !ref ||
    typeof ref !== 'object' ||
    !isNonEmptyString(ref.manifestId) ||
    !Number.isInteger(ref.trustedMinVersion) ||
    ref.trustedMinVersion < 1 ||
    !isNonEmptyString(ref.issuedAt) ||
    !isNonEmptyString(ref.keyId) ||
    !Number.isInteger(ref.keyVersion) ||
    !isNonEmptyString(ref.signature)
  ) {
    return {
      ok: false,
      code: 'RECOVERY_TRUSTED_REFERENCE_REQUIRED',
      reason: 'Referência externa assinada (recoveryReference) ausente ou malformada',
    };
  }
  if (ref.manifestId !== expectedManifestId) {
    return {
      ok: false,
      code: 'RECOVERY_MANIFEST_ID_MISMATCH',
      reason: `recoveryReference.manifestId (${ref.manifestId}) diverge de ${expectedManifestId}`,
    };
  }
  if (Array.isArray(revokedKeyIds) && revokedKeyIds.includes(ref.keyId)) {
    return { ok: false, code: 'KEY_REVOKED', reason: `Chave "${ref.keyId}" revogada` };
  }
  const keyRecord = Array.isArray(publicKeys) ? publicKeys.find(k => k && k.keyId === ref.keyId) : null;
  if (!keyRecord || !keyRecord.publicKeyPem || keyRecord.status === 'revoked') {
    return {
      ok: false,
      code: 'RECOVERY_TRUSTED_REFERENCE_REQUIRED',
      reason: `Chave pública ativa "${ref.keyId}" não encontrada para verificar recoveryReference`,
    };
  }
  if (!Number.isInteger(keyRecord.keyVersion) || keyRecord.keyVersion !== ref.keyVersion) {
    return { ok: false, code: 'KEY_VERSION_MISMATCH', reason: 'keyVersion de recoveryReference divergente' };
  }

  let validSig = false;
  try {
    validSig = crypto.verify(
      null,
      Buffer.from(canonicalizeRecoveryReference(ref), 'utf8'),
      keyRecord.publicKeyPem,
      Buffer.from(ref.signature, 'base64')
    );
  } catch {
    validSig = false;
  }
  if (!validSig) {
    return {
      ok: false,
      code: 'RECOVERY_REFERENCE_INVALID_SIGNATURE',
      reason: 'Assinatura Ed25519 da referência externa de recuperação é inválida',
    };
  }
  return { ok: true, trustedMinVersion: ref.trustedMinVersion };
}

/**
 * Recuperação administrativa explícita de estado corrompido ou ausente.
 * - Bloqueia chamadores automáticos do pipeline (`callerRole !== 'manual_admin_recovery'`).
 * - Exige `recoveryReference` assinada com Ed25519 e verificada contra `publicKeys`.
 * - Limitação documentada: se as chaves públicas forem configuradas manualmente no host,
 *   a segurança depende da custódia da chave privada fora do ambiente do agente.
 */
export function recoverRollbackState(statePath, {
  manifestId,
  minAcceptedManifestVersion,
  callerRole,
  isAutomatedPipeline = false,
  recoveryReference,
  publicKeys = [],
  revokedKeyIds = [],
  operatorReason,
}, fileSystem = fs) {
  if (isAutomatedPipeline === true || callerRole !== 'manual_admin_recovery') {
    return {
      ok: false,
      code: 'RECOVERY_AUTOMATED_CALLER_BLOCKED',
      reason: 'Recuperação anti-rollback é operação administrativa explícita e não pode ser executada pelo pipeline automático',
    };
  }
  if (!isNonEmptyString(operatorReason)) {
    return { ok: false, code: 'RECOVERY_REASON_REQUIRED', reason: 'operatorReason obrigatório para auditoria da recuperação' };
  }
  if (!isNonEmptyString(statePath) || !isNonEmptyString(manifestId)) {
    return { ok: false, code: 'ROLLBACK_STATE_INVALID_ARGS', reason: 'statePath e manifestId são obrigatórios' };
  }
  if (!Number.isInteger(minAcceptedManifestVersion) || minAcceptedManifestVersion < 1) {
    return { ok: false, code: 'ROLLBACK_STATE_INVALID_ARGS', reason: 'minAcceptedManifestVersion deve ser inteiro >= 1' };
  }

  const refCheck = verifyRecoveryReference(recoveryReference, manifestId, publicKeys, revokedKeyIds);
  if (!refCheck.ok) return refCheck;

  return withExclusiveLock(statePath, () => {
    const symCheck = assertNotSymlink(statePath, fileSystem);
    if (!symCheck.ok) return symCheck;

    const existing = readRollbackState(statePath, fileSystem);
    const floorVersion = existing.ok
      ? Math.max(existing.state.minAcceptedManifestVersion, refCheck.trustedMinVersion)
      : refCheck.trustedMinVersion;

    if (minAcceptedManifestVersion < floorVersion) {
      return {
        ok: false,
        code: 'ROLLBACK_DOWNGRADE_BLOCKED',
        reason: `Downgrade bloqueado: versão solicitada (${minAcceptedManifestVersion}) é inferior ao piso verificado (${floorVersion})`,
      };
    }

    const updatedAt = new Date().toISOString();
    const payload = {
      manifestId,
      minAcceptedManifestVersion,
      trustedReferenceMinVersion: refCheck.trustedMinVersion,
      previousVersion: existing.ok ? existing.state.minAcceptedManifestVersion : null,
      updatedAt,
      recoveredReason: operatorReason.trim(),
      stateChecksum: computeStateChecksum({ manifestId, minAcceptedManifestVersion, updatedAt }),
    };

    try {
      writeAtomicJson(statePath, payload, fileSystem);
      return { ok: true, code: 'RECOVERED', state: payload };
    } catch (err) {
      return { ok: false, code: 'ROLLBACK_WRITE_FAILED', reason: `Falha na escrita atômica: ${err.message}` };
    }
  }, fileSystem);
}
