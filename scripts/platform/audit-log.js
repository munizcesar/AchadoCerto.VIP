/**
 * scripts/platform/audit-log.js
 * Trilha de auditoria append-only em JSONL com validacao de caminho autorizado
 * e rejeicao de traversal/symlinks.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './secrets.js';

export const DEFAULT_AUDIT_DIR_REL = 'data/registry';
export const DEFAULT_AUDIT_LOG_REL = 'data/registry/operations-audit.jsonl';
const OPERATION_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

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

function assertNoSymlinkEscape(targetPath, authorizedRoot) {
  const resolvedRoot = path.resolve(authorizedRoot);
  const realRoot = fs.existsSync(resolvedRoot) ? fs.realpathSync(resolvedRoot) : resolvedRoot;

  let current = path.resolve(targetPath);
  while (true) {
    if (fs.existsSync(current)) {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink rejeitado na trilha de auditoria: "${current}"`);
      }
      const realCurrent = fs.realpathSync(current);
      if (!isPathInside(realCurrent, realRoot)) {
        throw new Error(`Caminho de auditoria resolve fora do diretorio autorizado: "${current}"`);
      }
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

/**
 * Valida e resolve o caminho do arquivo de log dentro do diretorio autorizado.
 */
export function resolveAuthorizedAuditLogPath({
  repoRoot = process.cwd(),
  authorizedDir,
  logPath,
} = {}) {
  const resolvedRepoRoot = path.resolve(repoRoot);
  const allowedBaseDir = authorizedDir
    ? path.resolve(authorizedDir)
    : path.resolve(resolvedRepoRoot, DEFAULT_AUDIT_DIR_REL);

  if (!isPathInside(allowedBaseDir, resolvedRepoRoot)) {
    throw new Error('Diretorio autorizado de auditoria deve estar dentro da raiz do repositorio.');
  }

  let candidate;
  if (!logPath) {
    candidate = path.resolve(resolvedRepoRoot, DEFAULT_AUDIT_LOG_REL);
  } else {
    if (typeof logPath !== 'string' || logPath.trim() === '' || logPath.includes('\0')) {
      throw new Error('Caminho de log invalido ou malformado.');
    }
    if (logPath.includes('..')) {
      throw new Error(`Tentativa de path traversal rejeitada no caminho de log: "${logPath}"`);
    }
    candidate = path.isAbsolute(logPath)
      ? path.resolve(logPath)
      : path.resolve(resolvedRepoRoot, logPath);
  }

  if (!isPathInside(candidate, allowedBaseDir)) {
    throw new Error(`Caminho de log fora do diretorio autorizado: "${candidate}"`);
  }

  if (!candidate.toLowerCase().endsWith('.jsonl')) {
    throw new Error(`Arquivo de auditoria deve possuir extensao .jsonl: "${candidate}"`);
  }

  assertNoSymlinkEscape(candidate, allowedBaseDir);
  return candidate;
}

/**
 * Gera um identificador seguro e rastreavel para operacoes.
 */
export function createOperationId(prefix = 'op') {
  const cleanPrefix = String(prefix).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'op';
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(4).toString('hex');
  return `${cleanPrefix}-${ts}-${rand}`;
}

/**
 * Registra uma entrada auditavel sanitizada no log JSONL.
 */
export function appendAuditEntry(
  entry,
  {
    repoRoot = process.cwd(),
    authorizedDir,
    logPath,
    env = process.env,
    extraSecrets = [],
  } = {}
) {
  const targetLogPath = resolveAuthorizedAuditLogPath({
    repoRoot,
    authorizedDir,
    logPath,
  });

  const opId = entry?.operationId || createOperationId('op');
  if (!OPERATION_ID_RE.test(opId)) {
    throw new Error(`operationId invalido para auditoria: "${opId}"`);
  }

  const actor =
    entry?.actor ||
    env?.GITHUB_ACTOR ||
    env?.USERNAME ||
    env?.USER ||
    'local-operator';

  const sanitized = redactSecrets(
    {
      operationId: opId,
      timestamp: entry?.timestamp || new Date().toISOString(),
      actor: String(actor),
      mode: entry?.mode || 'dry-run',
      action: entry?.action || 'UNSPECIFIED',
      result: entry?.result || 'unknown',
      targetFile: entry?.targetFile || null,
      changes: Array.isArray(entry?.changes) ? entry.changes : [],
      details: entry?.details ?? null,
      error: entry?.error ?? null,
    },
    { env, extraSecrets }
  );

  const line = JSON.stringify(sanitized);
  if (line.includes('\n') || line.includes('\r')) {
    throw new Error('Registro de auditoria invalido: quebras de linha nao permitidas em JSONL.');
  }
  JSON.parse(line);

  fs.mkdirSync(path.dirname(targetLogPath), { recursive: true });
  assertNoSymlinkEscape(targetLogPath, authorizedDir || path.resolve(repoRoot, DEFAULT_AUDIT_DIR_REL));
  fs.appendFileSync(targetLogPath, `${line}\n`, 'utf8');
  return sanitized;
}
