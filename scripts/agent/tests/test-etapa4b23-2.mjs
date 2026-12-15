#!/usr/bin/env node
/**
 * test-etapa4b23-2.mjs — Correção dos Achados da Auditoria 4B.23.1
 * AchadoCerto.VIP — Etapa 4B.23.2
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b23-2.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createTrustAdapterForTest,
  detectPayloadTrustInjection,
  evaluateOpportunityTrust,
  isTrustEvaluationEnabled,
} from '../trust/trust-adapter.js';
import { scoreEditorialOpportunity } from '../strategy/opportunity-scorer.js';
import {
  resetShadowCache,
  runEditorialShadowEvaluation,
} from '../strategy/shadow-mode.js';
import { createEditorialPlan } from '../content/editorial-planner.js';
import { initializeRollbackState } from '../trust/rollback-state.js';
import { signManifestWithPrivateKey } from '../trust/registry-verifier.js';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name} — ${err.message}`);
  }
}

const REF = new Date('2026-12-03T12:00:00Z');
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function makeOpp() {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W.';
  return {
    id: 'opp-sec',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    topic: 'Segurança da Mondial PE-38',
    pillar: 'casa',
    keywords: ['panela', 'mondial', 'pe-38'],
    readerNeed: 'Avaliar segurança e potência da panela elétrica',
    sources: [{
      type: 'official_manual',
      id: 'Manual PE-38',
      url: 'https://manuais.emondial.com/pe38.pdf',
      documentBytes: Buffer.from(doc, 'utf8'),
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_file',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual PE-38',
        sha256: sha256(doc),
      },
    }],
  };
}

console.log('\n🧪 ETAPA 4B.23.2 — TESTES ADVERSARIAIS DE RAIZ DE CONFIANÇA, CI E INJEÇÃO RECURSIVA\n');

await runTest('1. Tentativa de substituir publicKeys por options é bloqueada (TRUST_CONFIG_OVERRIDE_BLOCKED)', () => {
  const res = evaluateOpportunityTrust(makeOpp(), {
    trustEvaluationEnabled: true,
    publicKeys: [{ keyId: 'evil' }],
  });
  assert.equal(res.code, 'TRUST_CONFIG_OVERRIDE_BLOCKED');
  assert.equal(res.authenticity, false);
});

await runTest('2. Tentativa de substituir manifesto por options é bloqueada (TRUST_CONFIG_OVERRIDE_BLOCKED)', () => {
  const res = evaluateOpportunityTrust(makeOpp(), {
    trustEvaluationEnabled: true,
    manifest: { manifestId: 'evil' },
  });
  assert.equal(res.code, 'TRUST_CONFIG_OVERRIDE_BLOCKED');
});

await runTest('3. Tentativa de fornecer loaders arbitrários (trustConfigLoader/trustManifestLoader) é bloqueada', () => {
  const res = scoreEditorialOpportunity(makeOpp(), {
    referenceDate: REF,
    trustEvaluationEnabled: true,
    trustConfigLoader: () => ({ publicKeys: [] }),
    trustManifestLoader: () => ({}),
  });
  assert.equal(res.trustEvaluation.code, 'TRUST_CONFIG_OVERRIDE_BLOCKED');
});

await runTest('4. Tentativa de substituir caminhos via trustOptions do Shadow Mode é bloqueada', () => {
  const prod = { product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L', category: 'casa' };
  const opp = makeOpp();
  const kb = { benefits: ['Segurança'], sources: opp.sources };

  resetShadowCache();
  const shadow = runEditorialShadowEvaluation({
    canonicalProduct: prod,
    knowledge: kb,
    currentPlan: createEditorialPlan(prod, kb),
    referenceDate: REF,
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({ inventorySummary: { totalArticles: 0, totalProducts: 0 }, opportunities: [] }),
    trustOptions: {
      trustEvaluationEnabled: true,
      trustPublicKeysPath: '/tmp/evil-keys.json',
      trustManifestPath: '/tmp/evil-manifest.json',
    },
  });
  assert.equal(shadow.report.comparisons[0].trustEvaluation.code, 'TRUST_CONFIG_OVERRIDE_BLOCKED');
});

await runTest('5. Injeção aninhada em arrays e objetos é detectada recursivamente', () => {
  const opp = makeOpp();
  opp.sources[0].nested = [{ deep: { recoveryReference: { trustedMinVersion: 1 } } }];
  const findings = detectPayloadTrustInjection(opp);
  assert.ok(findings.some(f => f.includes('recoveryReference')));
  const res = evaluateOpportunityTrust(opp, { trustEvaluationEnabled: true });
  assert.equal(res.code, 'PAYLOAD_TRUST_INJECTION_BLOCKED');
});

await runTest('6. Injeção por propriedades herdadas (sem executar getters) é bloqueada', () => {
  let getterExecuted = false;
  const proto = {
    publicKeys: ['evil'],
    get trap() {
      getterExecuted = true;
      return 'boom';
    },
  };
  const payload = Object.create(proto);
  const findings = detectPayloadTrustInjection(payload);
  assert.equal(getterExecuted, false);
  assert.ok(findings.some(f => f.includes('publicKeys')));
  assert.ok(findings.some(f => f.includes('getter_blocked')));
});

await runTest('7. Objetos circulares e profundidade excessiva são tratados com segurança', () => {
  const circular = { a: {} };
  circular.a.self = circular;
  const circFindings = detectPayloadTrustInjection(circular);
  assert.ok(circFindings.some(f => f.includes('circular_reference')));

  let deep = { leaf: 1 };
  for (let i = 0; i < 20; i++) deep = { next: deep };
  const deepFindings = detectPayloadTrustInjection(deep, 5);
  assert.ok(deepFindings.some(f => f.includes('max_depth_exceeded')));
});

await runTest('8. Symlink no arquivo de chaves e no manifesto é bloqueado (SYMLINK_BLOQUEADO)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sym-4b232-'));
  const keysPath = path.join(tmpDir, 'keys.json');
  const manifestPath = path.join(tmpDir, 'manifest.json');
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    const mockSymKeysFs = {
      existsSync: () => true,
      lstatSync: (p) => ({
        isSymbolicLink: () => p === keysPath,
        isFile: () => true,
        size: 10,
      }),
      readFileSync: () => Buffer.from('{}'),
    };
    const resKeys = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
      fileSystem: mockSymKeysFs,
    }).evaluateOpportunityTrust(makeOpp(), { trustEvaluationEnabled: true });
    assert.equal(resKeys.code, 'SYMLINK_BLOQUEADO');

    const mockSymManFs = {
      existsSync: () => true,
      lstatSync: (p) => ({
        isSymbolicLink: () => p === manifestPath,
        isFile: () => true,
        size: Buffer.byteLength(JSON.stringify({ publicKeys: [{ keyId: 'k1', publicKeyPem: 'x' }] })),
      }),
      readFileSync: () => Buffer.from(JSON.stringify({ publicKeys: [{ keyId: 'k1', publicKeyPem: 'x' }] })),
    };
    const resMan = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
      fileSystem: mockSymManFs,
    }).evaluateOpportunityTrust(makeOpp(), { trustEvaluationEnabled: true });
    assert.equal(resMan.code, 'SYMLINK_BLOQUEADO');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('9. Caminho fora da raiz autorizada é bloqueado (FORA_DA_RAIZ_AUTORIZADA)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'root-4b232-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'out-4b232-'));
  try {
    const outsideKeys = path.join(outsideDir, 'keys.json');
    fs.writeFileSync(outsideKeys, '{}');
    const res = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: outsideKeys,
      manifestPath: path.join(tmpDir, 'manifest.json'),
      rollbackStatePath: path.join(tmpDir, 'rb.json'),
    }).evaluateOpportunityTrust(makeOpp(), { trustEvaluationEnabled: true });
    assert.equal(res.code, 'FORA_DA_RAIZ_AUTORIZADA');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

await runTest('10. CI=true, GITHUB_ACTIONS=true e NODE_ENV=production bloqueiam incondicionalmente', () => {
  const prevCI = process.env.CI;
  const prevGHA = process.env.GITHUB_ACTIONS;
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    process.env.CI = 'true';
    assert.equal(isTrustEvaluationEnabled({ trustEvaluationEnabled: true, allowInControlledTest: true }), false);
    delete process.env.CI;

    process.env.GITHUB_ACTIONS = 'true';
    assert.equal(isTrustEvaluationEnabled({ trustEvaluationEnabled: true, allowInControlledTest: true }), false);
    delete process.env.GITHUB_ACTIONS;

    process.env.NODE_ENV = 'production';
    assert.equal(isTrustEvaluationEnabled({ trustEvaluationEnabled: true, allowInControlledTest: true }), false);
  } finally {
    if (prevCI === undefined) delete process.env.CI; else process.env.CI = prevCI;
    if (prevGHA === undefined) delete process.env.GITHUB_ACTIONS; else process.env.GITHUB_ACTIONS = prevGHA;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
  }
});

await runTest('11. Ativação local controlada legítima, manifesto inválido, exceção e identidade editorial preservada', () => {
  const opp = makeOpp();
  const baseline = scoreEditorialOpportunity(opp, { referenceDate: REF });
  const active = scoreEditorialOpportunity(opp, { referenceDate: REF, trustEvaluationEnabled: true });

  assert.equal(active.score, baseline.score);
  assert.equal(active.classification, baseline.classification);
  assert.equal(active.evidenceQuality, baseline.evidenceQuality);
  assert.deepEqual(active.publicationReadiness, baseline.publicationReadiness);
  assert.equal(active.trustEvaluation.enabled, true);
  assert.equal(active.trustEvaluation.authenticity, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'err-4b232-'));
  try {
    const errRes = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: path.join(tmpDir, 'keys.json'),
      manifestPath: path.join(tmpDir, 'manifest.json'),
      rollbackStatePath: path.join(tmpDir, 'rb.json'),
      fileSystem: {
        existsSync: () => { throw new Error('IO crash'); },
      },
    }).evaluateOpportunityTrust(opp, { trustEvaluationEnabled: true });
    assert.equal(errRes.overallStatus, 'UNVERIFIED');
    assert.equal(errRes.authenticity, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`\n📊 Resultado 4B.23.2: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
