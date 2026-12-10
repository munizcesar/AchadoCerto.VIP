#!/usr/bin/env node
/**
 * execution.js — Execution ID + Lock + Idempotência
 * AchadoCerto.VIP — Agente Autônomo
 *
 * Gera ExecutionID único: YYYYMMDD-HHMMSS-UUID8
 * Garante que execuções concorrentes não interfiram via lock file.
 *
 * Uso:
 *   const exec = createExecution({ pilar: 'beleza', trigger: 'schedule' });
 *   if (!exec.lock.acquired) { console.log('Já existe execução rodando'); process.exit(0); }
 *   // ... pipeline ...
 *   exec.lock.release();
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname   = path.dirname(__filename);
const AGENT_DIR   = path.resolve(__dirname, '..');
const LOCK_FILE   = path.join(AGENT_DIR, 'agent.lock');

/**
 * Gera um ExecutionID único.
 * Formato: YYYYMMDD-HHMMSS-XXXXXXXX (ex: 20260711-080000-a1b2c3d4)
 */
export function generateExecutionId() {
  const now = new Date();
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  const time = now.toISOString().slice(11, 19).replace(/:/g, '');
  const uid  = crypto.randomBytes(4).toString('hex');
  return `${date}-${time}-${uid}`;
}

/**
 * Tenta adquirir o lock de execução.
 * Se outro processo já tiver o lock há menos de 30min, retorna false.
 * Se o lock estiver expirado (>30min), assume que o processo morreu e libera.
 *
 * @returns {{ acquired: boolean, reason: string }}
 */
export function acquireLock(lockFile = LOCK_FILE) {
  const MAX_LOCK_AGE_MS = 30 * 60 * 1000;
  const executionId = generateExecutionId();
  const payload = JSON.stringify({
    executionId,
    acquiredAt: new Date().toISOString(),
    pid: process.pid,
    host: process.env.HOSTNAME || 'local',
  }, null, 2);

  fs.mkdirSync(path.dirname(lockFile), { recursive: true });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lockFile, payload, { flag: 'wx', encoding: 'utf8' });
      return { acquired: true, reason: 'ok', executionId };
    } catch (err) {
      if (err.code !== 'EEXIST') {
        return { acquired: false, reason: `Erro ao criar lock: ${err.message}` };
      }

      let existingLock = null;
      let isExpired = false;
      try {
        existingLock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        const acquiredAtMs = new Date(existingLock.acquiredAt).getTime();
        const age = Number.isFinite(acquiredAtMs) ? Date.now() - acquiredAtMs : Infinity;
        if (age < MAX_LOCK_AGE_MS) {
          return {
            acquired: false,
            reason: `Lock ocupado por ${existingLock.executionId} desde ${existingLock.acquiredAt} (${Math.round(age / 1000)}s atrás)`,
          };
        }
        isExpired = true;
      } catch (_) {
        // Lock ilegível/corrompido: trata como expirado apenas uma vez via rename atômico
        isExpired = true;
      }

      if (!isExpired || attempt > 0) {
        return { acquired: false, reason: 'Lock ocupado por outra execução concorrente' };
      }

      // Remoção condicional atômica: apenas o processo que vencer renameSync limpa o lock órfão
      const stalePath = `${lockFile}.stale.${process.pid}.${Date.now()}`;
      try {
        fs.renameSync(lockFile, stalePath);
        try { fs.unlinkSync(stalePath); } catch (_) {}
        console.log(`   ⚠️  Lock expirado — removendo lock órfão de ${existingLock?.executionId || 'desconhecido'}`);
      } catch (_) {
        return { acquired: false, reason: 'Lock expirado já assumido por outra execução concorrente' };
      }
    }
  }

  return { acquired: false, reason: 'Não foi possível adquirir lock exclusivo' };
}

/**
 * Libera o lock de execução (opcionalmente validando o executionId dono do lock).
 */
export function releaseLock(expectedExecutionId = null, lockFile = LOCK_FILE) {
  try {
    if (!fs.existsSync(lockFile)) return false;
    if (expectedExecutionId) {
      try {
        const current = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        if (current?.executionId && current.executionId !== expectedExecutionId) {
          return false;
        }
      } catch (_) {}
    }
    fs.unlinkSync(lockFile);
    return true;
  } catch (_) {}
  return false;
}

/**
 * Cria um contexto de execução completo com ID + lock.
 *
 * @param {object} options
 * @param {string} options.pilar
 * @param {string} options.trigger - 'schedule' | 'manual' | 'workflow_dispatch'
 * @param {string} [options.lockFile]
 * @returns {object} { executionId, lock, meta }
 */
export function createExecution({ pilar, trigger, lockFile = LOCK_FILE } = {}) {
  const lock = acquireLock(lockFile);

  if (!lock.acquired) {
    return {
      executionId: null,
      lock: { acquired: false, reason: lock.reason },
      meta: null,
    };
  }

  const executionId = lock.executionId;

  const meta = {
    executionId,
    pilar: pilar || 'auto',
    trigger: trigger || 'unknown',
    startedAt: new Date().toISOString(),
    tag: 'afiliado-ok',
  };

  return { executionId, lock, meta };
}
