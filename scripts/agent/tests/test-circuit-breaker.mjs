#!/usr/bin/env node
/**
 * test-circuit-breaker.mjs — Testes unitários offline do Circuit Breaker (incluindo HALF_OPEN e Shopee)
 * Usa apenas stateFile temporário em os.tmpdir(), sem tocar no estado real.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCircuitBreaker } from '../core/circuit-breaker.js';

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

console.log('🧪 TESTES OFFLINE — Circuit Breaker (Shopee & HALF_OPEN)');
console.log('='.repeat(60));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cb-test-'));

try {
  await runCase('CLOSED permite requisições e abre após atingir failureThreshold', async () => {
    const stateFile = path.join(tmpDir, 'cb-open.json');
    const cb = createCircuitBreaker('shopee', {
      stateFile,
      failureThreshold: 3,
      resetTimeoutMs: 5000,
      halfOpenMaxRequests: 1,
    });

    assert.equal(cb.getState(), 'CLOSED');
    assert.equal(cb.canRequest(), true);

    cb.recordFailure(new Error('erro 1'));
    cb.recordFailure(new Error('erro 2'));
    assert.equal(cb.getState(), 'CLOSED');

    cb.recordFailure(new Error('erro 3'));
    assert.equal(cb.getState(), 'OPEN');
    assert.equal(cb.canRequest(), false);
  });

  await runCase('Transita OPEN -> HALF_OPEN após resetTimeoutMs e limita halfOpenMaxRequests', async () => {
    const stateFile = path.join(tmpDir, 'cb-half-open-limit.json');
    const cb = createCircuitBreaker('shopee', {
      stateFile,
      failureThreshold: 2,
      resetTimeoutMs: 25,
      halfOpenMaxRequests: 1,
    });

    cb.recordFailure(new Error('falha 1'));
    cb.recordFailure(new Error('falha 2'));
    assert.equal(cb.getState(), 'OPEN');

    await new Promise(r => setTimeout(r, 45));

    assert.equal(cb.getState(), 'HALF_OPEN');
    assert.equal(cb.canRequest(), true, 'Primeira tentativa em HALF_OPEN deve ser permitida');
    assert.equal(cb.canRequest(), false, 'Segunda tentativa em HALF_OPEN deve ser bloqueada');
  });

  await runCase('Falha em HALF_OPEN reabre o circuito imediatamente', async () => {
    const stateFile = path.join(tmpDir, 'cb-half-open-fail.json');
    const cb = createCircuitBreaker('shopee', {
      stateFile,
      failureThreshold: 2,
      resetTimeoutMs: 25,
      halfOpenMaxRequests: 1,
    });

    cb.recordFailure(new Error('falha 1'));
    cb.recordFailure(new Error('falha 2'));
    assert.equal(cb.getState(), 'OPEN');

    await new Promise(r => setTimeout(r, 45));
    assert.equal(cb.getState(), 'HALF_OPEN');
    assert.equal(cb.canRequest(), true);

    cb.recordFailure(new Error('falha durante probe HALF_OPEN'));
    assert.equal(cb.getState(), 'OPEN');
    assert.equal(cb.canRequest(), false);
  });

  await runCase('Sucesso em HALF_OPEN fecha o circuito (CLOSED)', async () => {
    const stateFile = path.join(tmpDir, 'cb-half-open-success.json');
    const cb = createCircuitBreaker('shopee', {
      stateFile,
      failureThreshold: 2,
      resetTimeoutMs: 25,
      halfOpenMaxRequests: 1,
    });

    cb.recordFailure(new Error('falha 1'));
    cb.recordFailure(new Error('falha 2'));
    await new Promise(r => setTimeout(r, 45));

    assert.equal(cb.getState(), 'HALF_OPEN');
    assert.equal(cb.canRequest(), true);

    cb.recordSuccess();
    assert.equal(cb.getState(), 'CLOSED');
    assert.equal(cb.canRequest(), true);
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
