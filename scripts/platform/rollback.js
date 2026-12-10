/**
 * scripts/platform/rollback.js
 * Backup protegido contra sobrescrita, rollback atomico verificavel por SHA-256
 * e helper transacional applyWithBackup.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appendAuditEntry, createOperationId } from './audit-log.js';
import { assertExecutionAllowed } from './control.js';

export const DEFAULT_BACKUP_REL = '.backups/ops';

const OPERATION_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

const AUTHORIZED_PATH_PATTERNS = [
  /^src\/content\/products\/[a-zA-Z0-9._-]+\.json$/,
  /^src\/content\/blog\/[a-zA-Z0-9._-]+\.md$/,
  /^data\/registry\/affiliate-links\.json$/,
];

function isPathInside(childPath, parentPath) {
  const resolvedChild = path.resolve(childPath);
  const resolvedParent = path.resolve(parentPath);
  const prefix = resolvedParent.endsWith(path.sep) ? resolvedParent : resolvedParent + path.sep;
  if (process.platform === 'win32') {
    return (
      resolvedChild.toLowerCase() === resolvedParent.toLowerCase() ||
      resolvedChild.toLowerCase().startsWith(prefix.toLowerCase())
    );
  }
  return resolvedChild === resolvedParent || resolvedChild.startsWith(prefix);
}

function assertNoSymlinkEscape(targetPath, rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  if (fs.existsSync(resolvedRoot) && fs.lstatSync(resolvedRoot).isSymbolicLink()) {
    throw new Error(`Diretorio raiz nao pode ser symlink: "${resolvedRoot}"`);
  }
  const realRoot = fs.existsSync(resolvedRoot) ? fs.realpathSync(resolvedRoot) : resolvedRoot;

  let current = path.resolve(targetPath);
  while (isPathInside(current, resolvedRoot)) {
    if (fs.existsSync(current)) {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink rejeitado no caminho: "${current}"`);
      }
      const realCurrent = fs.realpathSync(current);
      if (!isPathInside(realCurrent, realRoot)) {
        throw new Error(`Caminho real resolve fora da raiz autorizada: "${current}"`);
      }
    }
    if (
      (process.platform === 'win32' && current.toLowerCase() === resolvedRoot.toLowerCase()) ||
      current === resolvedRoot
    ) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function computeManifestIntegritySha256(operationId, files) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ schemaVersion: '1.0.0', operationId, files }))
    .digest('hex');
}

/**
 * Calcula SHA-256 hexadecimal de um arquivo existente.
 */
export function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

/**
 * Valida identificador de operacao para impedir path traversal no diretorio de backup.
 */
export function validateOperationId(operationId) {
  if (typeof operationId !== 'string' || !OPERATION_ID_RE.test(operationId)) {
    throw new Error(`operationId invalido ou malformado: "${operationId}"`);
  }
  return operationId;
}

/**
 * Valida caminho relativo autorizado dentro do repositorio, rejeitando traversal, symlinks e caminhos arbitrarios.
 */
export function validateAuthorizedRepoPath(relPath, repoRoot = process.cwd()) {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    throw new Error('Caminho relativo vazio ou invalido.');
  }
  if (
    relPath.includes('\0') ||
    relPath.includes('\\') ||
    relPath.includes('://') ||
    /^[A-Za-z]:/.test(relPath) ||
    relPath.startsWith('/')
  ) {
    throw new Error(`Caminho malformado rejeitado: "${relPath}"`);
  }

  const segments = relPath.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`Tentativa de path traversal ou segmento invalido rejeitado: "${relPath}"`);
  }

  const normalized = segments.join('/');
  const isAuthorized = AUTHORIZED_PATH_PATTERNS.some((re) => re.test(normalized));
  if (!isAuthorized) {
    throw new Error(`Caminho fora da lista autorizada para backup/rollback: "${normalized}"`);
  }

  const resolvedRoot = path.resolve(repoRoot);
  const resolvedTarget = path.resolve(resolvedRoot, normalized);
  if (!isPathInside(resolvedTarget, resolvedRoot)) {
    throw new Error(`Caminho resolve fora da raiz do repositorio: "${normalized}"`);
  }

  assertNoSymlinkEscape(resolvedTarget, resolvedRoot);

  return { normalized, resolvedTarget };
}

function resolveBackupDir(backupRoot, operationId) {
  validateOperationId(operationId);
  const resolvedBackupRoot = path.resolve(backupRoot);
  const backupDir = path.resolve(resolvedBackupRoot, operationId);
  if (!isPathInside(backupDir, resolvedBackupRoot)) {
    throw new Error(`Diretorio de backup fora da raiz permitida: "${operationId}"`);
  }
  return { resolvedBackupRoot, backupDir };
}

/**
 * Cria backup protegido contra sobrescrita e grava manifest.json com integridade SHA-256.
 */
export function createBackup({
  repoRoot = process.cwd(),
  backupRoot = path.resolve(repoRoot, DEFAULT_BACKUP_REL),
  operationId,
  targetFiles = [],
} = {}) {
  if (!Array.isArray(targetFiles) || targetFiles.length === 0) {
    throw new Error('Nenhum arquivo informado para backup.');
  }

  const { resolvedBackupRoot, backupDir } = resolveBackupDir(backupRoot, operationId);
  if (fs.existsSync(backupDir)) {
    throw new Error(`Backup ja existe para operationId "${operationId}"; sobrescrita bloqueada.`);
  }

  const uniqueFiles = Array.from(new Set(targetFiles));
  const validated = uniqueFiles.map((rel) => {
    const info = validateAuthorizedRepoPath(rel, repoRoot);
    if (!fs.existsSync(info.resolvedTarget)) {
      throw new Error(`Arquivo de origem nao existe para backup: "${info.normalized}"`);
    }
    return info;
  });

  fs.mkdirSync(resolvedBackupRoot, { recursive: true });
  assertNoSymlinkEscape(resolvedBackupRoot, resolvedBackupRoot);
  fs.mkdirSync(backupDir, { recursive: false });

  const entries = [];
  for (const { normalized, resolvedTarget } of validated) {
    const destPath = path.resolve(backupDir, normalized);
    if (!isPathInside(destPath, backupDir)) {
      throw new Error(`Destino de backup invalido: "${normalized}"`);
    }
    if (fs.existsSync(destPath)) {
      throw new Error(`Arquivo de backup ja existe (sobrescrita bloqueada): "${normalized}"`);
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const data = fs.readFileSync(resolvedTarget);
    fs.writeFileSync(destPath, data, { flag: 'wx' });

    const sha256 = computeFileSha256(resolvedTarget);
    entries.push({
      path: normalized,
      sha256,
      bytes: data.length,
    });
  }

  const manifest = {
    schemaVersion: '1.0.0',
    operationId,
    createdAt: new Date().toISOString(),
    files: entries,
    manifestSha256: computeManifestIntegritySha256(operationId, entries),
  };

  const manifestPath = path.join(backupDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { flag: 'wx', encoding: 'utf8' });
  return { backupDir, manifestPath, manifest };
}

/**
 * Executa ou simula rollback atomico verificavel por SHA-256, respeitando governanca e allowlist.
 */
export function executeRollback({
  repoRoot = process.cwd(),
  backupRoot = path.resolve(repoRoot, DEFAULT_BACKUP_REL),
  operationId,
  control,
  mode = 'dry-run',
  trigger = 'manual',
  explicitApproval = false,
  auditLogPath,
  auditAuthorizedDir,
  env = process.env,
  extraSecrets = [],
  actor,
  onAfterEachRestore,
} = {}) {
  const gate = assertExecutionAllowed({
    control,
    mode,
    trigger,
    explicitApproval,
    env,
  });

  if (!gate.allowed) {
    appendAuditEntry(
      {
        operationId: createOperationId('rb-blk'),
        actor,
        mode,
        action: 'ROLLBACK',
        result: 'blocked',
        details: { requestedOperationId: operationId },
        error: gate.reason,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
    );
    throw new Error(gate.reason);
  }

  const { resolvedBackupRoot, backupDir } = resolveBackupDir(backupRoot, operationId);
  assertNoSymlinkEscape(backupDir, resolvedBackupRoot);

  const manifestPath = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestPath) || fs.lstatSync(manifestPath).isSymbolicLink()) {
    throw new Error(`Manifesto de backup ausente ou invalido para "${operationId}".`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (
    !manifest ||
    manifest.schemaVersion !== '1.0.0' ||
    manifest.operationId !== operationId ||
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0
  ) {
    throw new Error(`Manifesto de backup invalido ou operationId divergente para "${operationId}".`);
  }

  const expectedIntegrity = computeManifestIntegritySha256(manifest.operationId, manifest.files);
  if (manifest.manifestSha256 !== expectedIntegrity) {
    throw new Error(`Integridade do manifesto violada para "${operationId}".`);
  }

  const seenPaths = new Set();
  const verifiedPlan = manifest.files.map((item) => {
    const { normalized, resolvedTarget } = validateAuthorizedRepoPath(item.path, repoRoot);
    if (seenPaths.has(normalized)) {
      throw new Error(`Caminho duplicado no manifesto: "${normalized}"`);
    }
    seenPaths.add(normalized);

    const backupFilePath = path.resolve(backupDir, normalized);
    if (!isPathInside(backupFilePath, backupDir)) {
      throw new Error(`Caminho de backup fora do diretorio permitido: "${normalized}"`);
    }
    assertNoSymlinkEscape(backupFilePath, backupDir);

    if (!fs.existsSync(backupFilePath) || fs.lstatSync(backupFilePath).isSymbolicLink()) {
      throw new Error(`Arquivo de backup ausente ou symlink invalido: "${normalized}"`);
    }

    const backupSha = computeFileSha256(backupFilePath);
    if (backupSha !== item.sha256) {
      throw new Error(`Divergencia de SHA-256 no backup de "${normalized}".`);
    }

    const existed = fs.existsSync(resolvedTarget);
    const previousBuffer = existed ? fs.readFileSync(resolvedTarget) : null;
    const currentSha = existed ? computeFileSha256(resolvedTarget) : null;

    return {
      path: normalized,
      resolvedTarget,
      backupFilePath,
      expectedSha256: item.sha256,
      currentSha256: currentSha,
      existed,
      previousBuffer,
    };
  });

  if (!gate.canWrite) {
    const entry = appendAuditEntry(
      {
        actor,
        mode: 'dry-run',
        action: 'ROLLBACK',
        result: 'simulated',
        details: {
          restoredFromOperationId: operationId,
          files: verifiedPlan.map((f) => ({
            path: f.path,
            currentSha256: f.currentSha256,
            expectedSha256: f.expectedSha256,
          })),
        },
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
    );
    return { restored: false, simulated: true, files: verifiedPlan, auditEntry: entry };
  }

  const writtenItems = [];
  const changes = [];
  try {
    for (const item of verifiedPlan) {
      assertNoSymlinkEscape(item.resolvedTarget, repoRoot);
      const data = fs.readFileSync(item.backupFilePath);
      fs.mkdirSync(path.dirname(item.resolvedTarget), { recursive: true });
      fs.writeFileSync(item.resolvedTarget, data);
      writtenItems.push(item);

      const restoredSha = computeFileSha256(item.resolvedTarget);
      if (restoredSha !== item.expectedSha256) {
        throw new Error(`Falha na verificacao SHA-256 pos-rollback de "${item.path}".`);
      }
      if (typeof onAfterEachRestore === 'function') {
        onAfterEachRestore(item.path);
      }

      changes.push({
        field: item.path,
        before: item.currentSha256,
        after: restoredSha,
      });
    }
  } catch (err) {
    // Reversao compensatoria para impedir restauracao parcial
    for (const item of writtenItems.reverse()) {
      try {
        if (item.existed && item.previousBuffer !== null) {
          fs.writeFileSync(item.resolvedTarget, item.previousBuffer);
        } else if (!item.existed && fs.existsSync(item.resolvedTarget)) {
          fs.unlinkSync(item.resolvedTarget);
        }
      } catch (_) {}
    }

    appendAuditEntry(
      {
        actor,
        mode: 'apply',
        action: 'ROLLBACK',
        result: 'error',
        details: { restoredFromOperationId: operationId },
        error: err,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
    );
    throw err;
  }

  const entry = appendAuditEntry(
    {
      actor,
      mode: 'apply',
      action: 'ROLLBACK',
      result: 'success',
      targetFile: verifiedPlan.map((f) => f.path).join(', '),
      changes,
      details: { restoredFromOperationId: operationId },
    },
    { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
  );

  return { restored: true, simulated: false, files: verifiedPlan, auditEntry: entry };
}

/**
 * Helper transacional obrigatorio:
 * 1. Valida autorizacao
 * 2. Valida caminhos
 * 3. Cria backup
 * 4. Registra inicio da operacao
 * 5. Executa escrita autorizada
 * 6. Verifica resultado
 * 7. Registra sucesso ou falha (revertendo automaticamente em erro)
 */
export async function applyWithBackup({
  repoRoot = process.cwd(),
  backupRoot = path.resolve(repoRoot, DEFAULT_BACKUP_REL),
  operationId = createOperationId('tx'),
  action = 'AUTHORIZED_WRITE',
  targetFiles = [],
  control,
  mode = 'dry-run',
  trigger = 'manual',
  adapter = null,
  explicitApproval = false,
  auditLogPath,
  auditAuthorizedDir,
  env = process.env,
  extraSecrets = [],
  actor,
  applyFn,
  verifyFn,
} = {}) {
  // 1. Validar autorizacao
  const gate = assertExecutionAllowed({
    control,
    mode,
    trigger,
    adapter,
    explicitApproval,
    env,
  });

  if (!gate.allowed) {
    appendAuditEntry(
      {
        operationId,
        actor,
        mode,
        action,
        result: 'blocked',
        targetFile: targetFiles.join(', '),
        error: gate.reason,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
    );
    throw new Error(gate.reason);
  }

  // 2. Validar todos os caminhos antes de qualquer acao
  const validated = targetFiles.map((rel) => validateAuthorizedRepoPath(rel, repoRoot));

  if (!gate.canWrite) {
    const simulated = appendAuditEntry(
      {
        operationId,
        actor,
        mode: 'dry-run',
        action,
        result: 'simulated',
        targetFile: validated.map((v) => v.normalized).join(', '),
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
    );
    return { applied: false, simulated: true, operationId, auditEntry: simulated };
  }

  if (typeof applyFn !== 'function') {
    throw new Error('Funcao applyFn obrigatoria para operacao --apply.');
  }

  // 3. Criar backup antes de qualquer escrita
  const backup = createBackup({
    repoRoot,
    backupRoot,
    operationId,
    targetFiles: validated.map((v) => v.normalized),
  });

  const beforeHashes = Object.fromEntries(
    backup.manifest.files.map((f) => [f.path, f.sha256])
  );

  // 4. Registrar inicio da operacao
  appendAuditEntry(
    {
      operationId,
      actor,
      mode: 'apply',
      action: `${action}_START`,
      result: 'started',
      targetFile: validated.map((v) => v.normalized).join(', '),
    },
    { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
  );

  try {
    // 5. Executar escrita autorizada
    const writeResult = await applyFn(validated);

    // 6. Verificar resultado
    const changes = [];
    for (const item of validated) {
      if (!fs.existsSync(item.resolvedTarget)) {
        throw new Error(`Arquivo esperado ausente apos escrita: "${item.normalized}"`);
      }
      assertNoSymlinkEscape(item.resolvedTarget, repoRoot);
      const afterSha = computeFileSha256(item.resolvedTarget);
      changes.push({
        field: item.normalized,
        before: beforeHashes[item.normalized],
        after: afterSha,
      });
    }
    if (typeof verifyFn === 'function') {
      const ok = await verifyFn(validated, writeResult);
      if (ok === false) {
        throw new Error('Verificacao pos-escrita (verifyFn) falhou.');
      }
    }

    // 7a. Registrar sucesso
    const auditEntry = appendAuditEntry(
      {
        operationId,
        actor,
        mode: 'apply',
        action,
        result: 'success',
        targetFile: validated.map((v) => v.normalized).join(', '),
        changes,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
    );

    return { applied: true, simulated: false, operationId, backup, changes, writeResult, auditEntry };
  } catch (err) {
    // Reverter a partir do backup recem-criado e registrar falha
    try {
      executeRollback({
        repoRoot,
        backupRoot,
        operationId,
        control,
        mode: 'apply',
        trigger: 'manual',
        explicitApproval: true,
        auditLogPath,
        auditAuthorizedDir,
        env,
        extraSecrets,
        actor,
      });
    } catch (_) {}

    appendAuditEntry(
      {
        operationId,
        actor,
        mode: 'apply',
        action,
        result: 'error',
        targetFile: validated.map((v) => v.normalized).join(', '),
        error: err,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env, extraSecrets }
    );
    throw err;
  }
}
