#!/usr/bin/env node
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { acquireLock, releaseLock } from '../core/execution.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-novo-post-lock-'));
let passed = 0;
const total = 2;

try {
  // Simula o padrão de finally do novo-post.js: releaseLock(directLock.executionId)
  const lockFile = path.join(tmpDir, 'agent.lock');
  const directLock = acquireLock(lockFile);
  assert.strictEqual(directLock.acquired, true);
  assert.ok(directLock.executionId, 'directLock deve possuir executionId');

  // Caso 1: id diferente NÃO libera o lock no finally
  let released = false;
  await Promise.resolve()
    .finally(() => {
      if (directLock?.acquired) {
        released = releaseLock('outro-execution-id', lockFile);
      }
    });
  assert.strictEqual(released, false);
  assert.strictEqual(fs.existsSync(lockFile), true, 'Lock deve permanecer no disco quando executionId não confere');
  console.log('✅ Caso 1: finally com executionId diferente NÃO libera o lock');
  passed++;

  // Caso 2: directLock.executionId correspondente libera o lock no finally
  await Promise.resolve()
    .finally(() => {
      if (directLock?.acquired) {
        released = releaseLock(directLock.executionId, lockFile);
      }
    });
  assert.strictEqual(released, true);
  assert.strictEqual(fs.existsSync(lockFile), false, 'Lock deve ser removido quando executionId confere');
  console.log('✅ Caso 2: finally com directLock.executionId correspondente libera o lock');
  passed++;

  console.log(`\n📊 Resultado offline: ${passed}/${total}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
