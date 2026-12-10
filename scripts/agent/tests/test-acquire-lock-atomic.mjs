#!/usr/bin/env node
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { acquireLock, releaseLock } from '../core/execution.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-acquire-lock-'));
let passed = 0;
const total = 3;

try {
  // Caso 1: duas tentativas concorrentes no mesmo arquivo em tmpdir — só uma adquire
  const lock1 = path.join(tmpDir, 'concurrent.lock');
  const [resA, resB] = await Promise.all([
    Promise.resolve().then(() => acquireLock(lock1)),
    Promise.resolve().then(() => acquireLock(lock1)),
  ]);
  const acquiredCount = [resA, resB].filter((r) => r.acquired).length;
  assert.strictEqual(acquiredCount, 1, `Esperado exatamente 1 acquireLock bem-sucedido, obtido ${acquiredCount}`);
  const winner = resA.acquired ? resA : resB;
  assert.strictEqual(releaseLock(winner.executionId, lock1), true);
  console.log('✅ Caso 1: duas tentativas concorrentes — apenas uma adquire o lock');
  passed++;

  // Caso 2: lock expirado (>= 30 min) é removido e a aquisição seguinte tem sucesso
  const lock2 = path.join(tmpDir, 'expired.lock');
  const expiredAt = new Date(Date.now() - 31 * 60 * 1000).toISOString();
  fs.writeFileSync(lock2, JSON.stringify({ executionId: 'old-expired-id', acquiredAt: expiredAt }));
  const resExpired = acquireLock(lock2);
  assert.strictEqual(resExpired.acquired, true, `Esperado adquirir após lock expirado: ${resExpired.reason}`);
  assert.notStrictEqual(resExpired.executionId, 'old-expired-id');
  assert.strictEqual(releaseLock(resExpired.executionId, lock2), true);
  console.log('✅ Caso 2: lock expirado (>= 30 min) é removido e nova aquisição tem sucesso');
  passed++;

  // Caso 3: lock corrompido é tratado sem travar e nova aquisição tem sucesso
  const lock3 = path.join(tmpDir, 'corrupted.lock');
  fs.writeFileSync(lock3, '{{{json-corrompido');
  const resCorrupt = acquireLock(lock3);
  assert.strictEqual(resCorrupt.acquired, true, `Esperado adquirir após lock corrompido: ${resCorrupt.reason}`);
  const saved = JSON.parse(fs.readFileSync(lock3, 'utf8'));
  assert.strictEqual(saved.executionId, resCorrupt.executionId);
  assert.strictEqual(releaseLock(resCorrupt.executionId, lock3), true);
  console.log('✅ Caso 3: lock corrompido é tratado sem travar e nova aquisição tem sucesso');
  passed++;

  console.log(`\n📊 Resultado offline: ${passed}/${total}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
