#!/usr/bin/env node
/**
 * test-trust.mjs — Testes unitários offline do módulo trust
 * Sem chamadas de rede, sem credenciais reais e sem escrita no repositório.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluateOpportunityTrust,
  isTrustEvaluationEnabled,
} from '../trust/trust-adapter.js';
import { evaluateIsolatedTrust } from '../trust/trust-evaluator.js';
import {
  initializeRollbackState,
  readRollbackState,
  verifyAndAdvanceRollbackState,
} from '../trust/rollback-state.js';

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

console.log('🧪 TESTES OFFLINE — Módulo Trust');
console.log('='.repeat(60));

await runCase('trust-adapter exporta evaluateOpportunityTrust e isTrustEvaluationEnabled (desligado por padrão)', async () => {
  assert.equal(typeof evaluateOpportunityTrust, 'function');
  assert.equal(typeof isTrustEvaluationEnabled, 'function');
  assert.equal(isTrustEvaluationEnabled(), false);
});

await runCase('Avaliador rejeita fonte sem origem verificada (fail-closed)', async () => {
  const res = evaluateIsolatedTrust({
    manifest: null,
    document: {
      documentId: 'doc-sem-origem',
      originObserved: 'https://fonte-nao-verificada.example.com/manual.pdf',
      issuerAuthenticated: false,
    },
    evidences: [],
    claims: [],
  });

  assert.equal(res.ok, false);
  assert.equal(res.decision.dimensions.provenance, false);
  assert.equal(res.decision.originStates.originApproved, null);
  assert.ok(Array.isArray(res.reasons) && res.reasons.length > 0);
});

await runCase('rollback-state registra, lê e avança estado anti-rollback em tmpdir sem escrever post', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-trust-rb-'));
  const statePath = path.join(tmpDir, 'rollback-state.json');

  try {
    const init = initializeRollbackState(statePath, {
      manifestId: 'manifest-teste-001',
      minAcceptedManifestVersion: 1,
    });
    assert.equal(init.ok, true);

    const read1 = readRollbackState(statePath);
    assert.equal(read1.ok, true);
    assert.equal(read1.state.manifestId, 'manifest-teste-001');
    assert.equal(read1.state.minAcceptedManifestVersion, 1);

    const adv = verifyAndAdvanceRollbackState(statePath, {
      manifestId: 'manifest-teste-001',
      manifestVersion: 2,
      minAcceptedManifestVersion: 2,
    });
    assert.equal(adv.ok, true);

    const read2 = readRollbackState(statePath);
    assert.equal(read2.ok, true);
    assert.equal(read2.state.minAcceptedManifestVersion, 2);

    const downgrade = verifyAndAdvanceRollbackState(statePath, {
      manifestId: 'manifest-teste-001',
      manifestVersion: 1,
      minAcceptedManifestVersion: 1,
    });
    assert.equal(downgrade.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
