#!/usr/bin/env node
/**
 * test-strategy.mjs — Testes unitários offline do módulo strategy e hook no editorial-planner
 * Sem chamadas de rede, sem escrita em src/content/blog e sem publicação.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEditorialPlan } from '../content/editorial-planner.js';
import {
  isShadowModeEnabled,
  runEditorialShadowEvaluation,
  resetShadowCache,
} from '../strategy/shadow-mode.js';
import { scoreEditorialOpportunity } from '../strategy/opportunity-scorer.js';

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

console.log('🧪 TESTES OFFLINE — Strategy & Shadow Mode');
console.log('='.repeat(60));

await runCase('Shadow mode fica desligado por padrão e não executa no createEditorialPlan', async () => {
  assert.equal(isShadowModeEnabled(), false);

  let called = false;
  const plan = createEditorialPlan(
    { product_name: 'Sabonete Facial Neutro', category: 'beleza' },
    { benefits: ['Limpeza suave'] },
    { shadowRunner: () => { called = true; return { ok: true }; } }
  );

  assert.ok(plan);
  assert.equal(called, false);
});

await runCase('Avaliação shadow é registrada sem publicar nem criar post', async () => {
  resetShadowCache();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-strategy-shadow-'));
  try {
    let capturedShadow = null;
    const plan = createEditorialPlan(
      { product_name: 'Protetor Solar FPS 50', category: 'beleza' },
      { benefits: ['Proteção UVA/UVB'] },
      {
        shadowMode: true,
        outputDir: tmpDir,
        writeReports: false,
        onShadowResult: (res) => { capturedShadow = res; },
      }
    );

    assert.ok(plan);
    assert.ok(capturedShadow);

    const directEval = runEditorialShadowEvaluation({
      canonicalProduct: { product_name: 'Protetor Solar FPS 50', category: 'beleza' },
      knowledge: { benefits: ['Proteção UVA/UVB'] },
      currentPlan: plan,
      shadowMode: true,
      outputDir: tmpDir,
      writeReports: false,
      rootDir: process.cwd(),
    });

    assert.ok(directEval);
    assert.equal(directEval.shadowOnly ?? true, true);
    if (directEval.report?.execution) {
      assert.equal(directEval.report.execution.articlesPublished, false);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runCase('opportunity-scorer aceita entrada vazia sem quebrar', async () => {
  const scored = scoreEditorialOpportunity({});
  assert.ok(scored && typeof scored === 'object');
  assert.equal(typeof scored.score, 'number');
  assert.ok(typeof scored.classification === 'string' && scored.classification.length > 0);
});

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
