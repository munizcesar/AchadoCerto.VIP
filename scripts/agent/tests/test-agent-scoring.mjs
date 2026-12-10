#!/usr/bin/env node
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { computeCliExitCode } from '../agent.js';
import { calculateFinalScore } from '../validators/final-score.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-agent-scoring-'));
let passed = 0;
const total = 2;

try {
  // Caso 1: calculateFinalScore com imgValidation/coherenceResult reais reflete a validação (não é 100 fixo)
  const baseInput = {
    productValidation: { score: 100, passed: true },
    category: 'beleza',
    seoResult: { pass: true, errors: [], warnings: [] },
    editorialResult: { passed: true, editorialScore: { score: 48, maxScore: 50 } },
    auditChecks: [
      { name: 'affiliate_tag', pass: true },
      { name: 'affiliate_url', pass: true },
    ],
    markdownContent: [
      '---',
      'title: "Teste"',
      'draft: true',
      '---',
      '',
      'Confira os detalhes, veja as vantagens e acesse a oferta.',
      '',
      '[Confira na Amazon](https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20)',
    ].join('\n'),
  };

  const perfect = calculateFinalScore({
    ...baseInput,
    imageValidation: { score: 100, passed: true },
    coherenceResult: { score: 100, passed: true },
  });

  const degraded = calculateFinalScore({
    ...baseInput,
    imageValidation: { score: 20, passed: false },
    coherenceResult: { score: 30, passed: false },
  });

  assert.strictEqual(perfect.dimensions.image.score, 100);
  assert.strictEqual(perfect.dimensions.semantic_coherence.score, 100);
  assert.strictEqual(degraded.passed, false);
  assert.ok(degraded.score < perfect.score, `Esperado score degradado (${degraded.score}) < score perfeito (${perfect.score})`);
  assert.strictEqual(degraded.dimensions.image.score, 20);
  assert.strictEqual(degraded.dimensions.semantic_coherence.score, 30);
  console.log('✅ Caso 1: calculateFinalScore reflete imgValidation e coherenceResult reais');
  passed++;

  // Caso 2: computeCliExitCode retorna código certo para completado, dryRun e falho
  assert.strictEqual(computeCliExitCode({ completed: true, finalState: 'DONE', dryRun: false }), 0);
  assert.strictEqual(computeCliExitCode({ completed: true, finalState: 'DONE', dryRun: true }), 0);
  assert.strictEqual(computeCliExitCode({ completed: false, finalState: 'LOCKED', dryRun: false }), 1);
  assert.strictEqual(computeCliExitCode({ completed: false, finalState: 'FAIL', dryRun: false }), 1);
  assert.strictEqual(computeCliExitCode(null), 1);
  console.log('✅ Caso 2: computeCliExitCode retorna 0 para completado/dryRun e 1 para falho/locked');
  passed++;

  console.log(`\n📊 Resultado offline: ${passed}/${total}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
