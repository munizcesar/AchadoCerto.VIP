#!/usr/bin/env node
/**
 * test-execution-owner.mjs — Testes unitários offline do owner check em releaseLock
 * Usa apenas lockFile em diretório temporário (os.tmpdir()), sem tocar o lock real.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireLock, releaseLock, createExecution } from '../core/execution.js';

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name}: ${err.message}`);
  }
}

console.log('🧪 TESTES OFFLINE — Execution releaseLock Owner Check');
console.log('='.repeat(60));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-exec-owner-'));

try {
  await runCase('releaseLock com executionId errado NÃO libera o lock', async () => {
    const lockFile = path.join(tmpDir, 'lock-wrong.lock');
    const lock = acquireLock(lockFile);
    assert.equal(lock.acquired, true);
    assert.equal(fs.existsSync(lockFile), true);

    const released = releaseLock('wrong-execution-id', lockFile);
    assert.equal(released, false);
    assert.equal(fs.existsSync(lockFile), true);

    assert.equal(releaseLock(lock.executionId, lockFile), true);
  });

  await runCase('releaseLock com o executionId certo libera o lock', async () => {
    const lockFile = path.join(tmpDir, 'lock-right.lock');
    const lock = acquireLock(lockFile);
    assert.equal(lock.acquired, true);

    const released = releaseLock(lock.executionId, lockFile);
    assert.equal(released, true);
    assert.equal(fs.existsSync(lockFile), false);
  });

  await runCase('Lock adquirido por uma execução não pode ser liberado por outra execução', async () => {
    const lockFile = path.join(tmpDir, 'lock-cross.lock');
    const execA = createExecution({ pilar: 'casa', trigger: 'manual', lockFile });
    assert.equal(execA.lock.acquired, true);

    const execB = createExecution({ pilar: 'beleza', trigger: 'manual', lockFile });
    assert.equal(execB.lock.acquired, false);
    assert.equal(execB.executionId, null);

    // Tentativa de outra execução liberar usando um ID alheio falha
    assert.equal(releaseLock('20261210-000000-otherid1', lockFile), false);
    assert.equal(fs.existsSync(lockFile), true);

    // Apenas a execução dona consegue liberar
    assert.equal(releaseLock(execA.executionId, lockFile), true);
    assert.equal(fs.existsSync(lockFile), false);
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
