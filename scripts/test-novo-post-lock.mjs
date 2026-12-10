#!/usr/bin/env node
/**
 * test-novo-post-lock.mjs — Verifica que falhas em main() de scripts/novo-post.js
 * liberam o lock (scripts/agent/agent.lock) passando pelo .finally().
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const novoPostPath = path.join(repoRoot, 'scripts', 'novo-post.js');
const lockPath = path.join(repoRoot, 'scripts', 'agent', 'agent.lock');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-novo-post-lock-'));

try {
  assert.equal(fs.existsSync(lockPath), false, 'agent.lock não deve existir antes do teste');

  // 1. Caminho de falha: plataforma não reconhecida (antes chamava process.exit(1) e deixava lock órfão)
  const failRes = spawnSync(
    process.execPath,
    [novoPostPath, 'https://plataforma-desconhecida.example.com/produto'],
    { cwd: tmpDir, encoding: 'utf8' }
  );
  assert.equal(failRes.status, 1, 'Deve retornar exit code 1 em plataforma desconhecida');
  assert.equal(fs.existsSync(lockPath), false, 'agent.lock deve ser liberado após falha em main()');
  console.log('PASS: 1. Falha de plataforma desconhecida retorna exit 1 e libera agent.lock');

  // 2. Caminho de saída sem URL (antes chamava process.exit(0) e deixava lock órfão)
  const usageRes = spawnSync(
    process.execPath,
    [novoPostPath],
    { cwd: tmpDir, encoding: 'utf8' }
  );
  assert.equal(usageRes.status, 0, 'Deve retornar exit code 0 sem URL');
  assert.equal(fs.existsSync(lockPath), false, 'agent.lock deve ser liberado após saída sem URL');
  console.log('PASS: 2. Saída sem URL retorna exit 0 e libera agent.lock');

  console.log('ALL PASSED: 2/2 cases');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
