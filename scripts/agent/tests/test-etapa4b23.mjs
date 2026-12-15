#!/usr/bin/env node
/**
 * test-etapa4b23.mjs — Integração Controlada e Observacional do Núcleo de Confiança
 * AchadoCerto.VIP — Etapa 4B.23
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b23.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createTrustAdapterForTest,
  evaluateOpportunityTrust,
  isTrustEvaluationEnabled,
} from '../trust/trust-adapter.js';
import { initializeRollbackState } from '../trust/rollback-state.js';
import { signManifestWithPrivateKey } from '../trust/registry-verifier.js';
import { scoreEditorialOpportunity } from '../strategy/opportunity-scorer.js';
import {
  resetShadowCache,
  runEditorialShadowEvaluation,
} from '../strategy/shadow-mode.js';
import { createEditorialPlan } from '../content/editorial-planner.js';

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

function makeKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    keyId: 'k1',
    keyVersion: 1,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function makeTrustFixture(docText = 'Manual Oficial Mondial PE-38. Limite máximo de 4/5 da cuba.') {
  const keys = makeKeys();
  const docHash = sha256(docText);
  const entry = {
    registryEntryId: 'reg-pe38',
    documentId: 'doc-pe38',
    declaredIssuer: 'Mondial',
    originObserved: 'manuais.emondial.com',
    originApproved: 'manuais.emondial.com',
    allowedHosts: ['manuais.emondial.com'],
    issuerAuthenticated: false,
    documentIdentity: 'Manual PE-38',
    documentVersion: '1.0',
    expectedSha256: docHash,
    extractedTextSha256: docHash,
    usageScope: 'safety',
    coveredModelsOrNorms: ['PE-38'],
    allowedClaimDomains: ['safety_spec'],
    freshnessPolicy: { category: 'manual', maxAgeDays: 365 },
    status: 'approved',
    approvedBy: 'editor',
    approvedAt: '2026-12-01T00:00:00Z',
  };
  const manifest = signManifestWithPrivateKey({
    manifestId: 'm-4b23',
    manifestVersion: 5,
    minAcceptedManifestVersion: 5,
    keyId: 'k1',
    keyVersion: 1,
    revokedKeyIds: [],
    signedAt: '2026-12-02T00:00:00Z',
    entries: [entry],
  }, keys.privateKeyPem);
  const trustDocument = {
    documentId: 'doc-pe38',
    sourceId: 'src-pe38',
    originObserved: {
      url: 'https://manuais.emondial.com/pe38.pdf',
      domain: 'manuais.emondial.com',
      redirectChain: ['https://manuais.emondial.com/pe38.pdf'],
    },
    originApproved: 'manuais.emondial.com',
    issuerAuthenticated: false,
    documentIdentity: 'Manual PE-38',
    documentVersion: '1.0',
    sha256: docHash,
    publishedAt: '2026-11-01',
  };
  const trustEvidences = [{
    evidenceId: 'ev-1',
    documentId: 'doc-pe38',
    documentSha256: docHash,
    page: 1,
    section: 'Segurança',
    literalExcerpt: 'Limite máximo de 4/5 da cuba.',
    extractionMethod: 'human_curated',
    reviewState: 'human_verified',
    reviewedBy: 'editor',
    reviewedAt: '2026-12-02T00:00:00Z',
  }];
  const trustClaims = [{
    claimId: 'c1',
    domain: 'safety_spec',
    text: 'Limite da cuba 4/5',
    requiresProof: true,
    evidenceIds: ['ev-1'],
  }];

  return { keys, docText, docHash, manifest, trustDocument, trustEvidences, trustClaims };
}

function makeBaseOpportunity(extraSource = {}) {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W. Limite máximo de 4/5 da cuba.';
  return {
    id: 'opp-4b23',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    topic: 'Segurança e potência da Mondial PE-38',
    pillar: 'casa',
    keywords: ['panela', 'mondial', 'pe-38'],
    readerNeed: 'Avaliar segurança e potência da panela elétrica',
    sources: [{
      type: 'official_manual',
      id: 'Manual PE-38',
      url: 'https://manuais.emondial.com/pe38.pdf',
      documentBytes: Buffer.from(doc, 'utf8'),
      supports: 'Capacidade 5L, potência 900W e limite máximo de 4/5 da cuba da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_file',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual PE-38',
        sha256: sha256(doc),
      },
      ...extraSource,
    }],
  };
}

function withTrustEnv(fx, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-4b23-'));
  const rbPath = path.join(tmpDir, 'rollback-state.json');
  const keysPath = path.join(tmpDir, 'public-keys.json');
  const manifestPath = path.join(tmpDir, 'manifest.json');
  try {
    initializeRollbackState(rbPath, { manifestId: fx.manifest.manifestId, minAcceptedManifestVersion: 5 });
    fs.writeFileSync(keysPath, JSON.stringify({ publicKeys: [{ keyId: fx.keys.keyId, keyVersion: fx.keys.keyVersion, publicKeyPem: fx.keys.publicKeyPem }] }));
    fs.writeFileSync(manifestPath, JSON.stringify(fx.manifest));
    return fn({ rbPath, keysPath, manifestPath, tmpDir });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('\n🧪 ETAPA 4B.23 — INTEGRAÇÃO CONTROLADA DO NÚCLEO DE CONFIANÇA\n');

await runTest('1. Recurso desativado por padrão (comportamento anterior 100% intacto)', () => {
  assert.equal(isTrustEvaluationEnabled(), false);
  const opp = makeBaseOpportunity();
  const res = scoreEditorialOpportunity(opp, { referenceDate: REF });
  assert.equal('trustEvaluation' in res, false);
  assert.equal(res.classification, 'PRODUZIR');
  assert.equal(res.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
});

await runTest('2. Recurso ativado em ambiente local controlado com manifesto válido (authenticity permanece false)', () => {
  const fx = makeTrustFixture('Manual Oficial Mondial PE-38 5L 900W. Limite máximo de 4/5 da cuba.');
  withTrustEnv(fx, ({ rbPath, keysPath, manifestPath, tmpDir }) => {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
    });
    const opp = makeBaseOpportunity({
      trustDocument: fx.trustDocument,
      trustEvidences: fx.trustEvidences,
      trustClaims: fx.trustClaims,
    });
    const trustRes = adapter.evaluateOpportunityTrust(opp, { referenceDate: REF, trustEvaluationEnabled: true });
    assert.equal(trustRes.enabled, true);
    assert.equal(trustRes.observationalOnly, true);
    assert.equal(trustRes.overallStatus, 'DOCUMENTAL_DISPONIVEL');
    assert.equal(trustRes.authenticity, false);
    assert.equal(trustRes.issuerAuthenticated, false);
    assert.equal(trustRes.humanReviewAuthenticated, false);
  });
});

await runTest('3. Assinatura inválida no manifesto resulta em UNVERIFIED sem quebrar o planejador', () => {
  const fx = makeTrustFixture();
  const otherKeys = makeKeys();
  const badManifest = signManifestWithPrivateKey({ ...fx.manifest }, otherKeys.privateKeyPem);
  withTrustEnv({ ...fx, manifest: badManifest }, ({ rbPath, keysPath, manifestPath, tmpDir }) => {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
    });
    const res = adapter.evaluateOpportunityTrust(makeBaseOpportunity({ trustDocument: fx.trustDocument }), {
      referenceDate: REF,
      trustEvaluationEnabled: true,
    });
    assert.equal(res.overallStatus, 'UNVERIFIED');
    assert.equal(res.code, 'INVALID_SIGNATURE');
    assert.equal(res.authenticity, false);
  });
});

await runTest('4. Manifesto ausente resulta em UNVERIFIED (MANIFEST_MISSING)', () => {
  const fx = makeTrustFixture();
  withTrustEnv(fx, ({ rbPath, keysPath, tmpDir }) => {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath: path.join(tmpDir, 'nao-existe.json'),
      rollbackStatePath: rbPath,
    });
    const res = adapter.evaluateOpportunityTrust(makeBaseOpportunity({ trustDocument: fx.trustDocument }), {
      trustEvaluationEnabled: true,
    });
    assert.equal(res.overallStatus, 'UNVERIFIED');
    assert.equal(res.code, 'MANIFEST_MISSING');
  });
});

await runTest('5. Documento sem hash correspondente é bloqueado na avaliação documental (HASH_MISMATCH)', () => {
  const fx = makeTrustFixture();
  withTrustEnv(fx, ({ rbPath, keysPath, manifestPath, tmpDir }) => {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
    });
    const res = adapter.evaluateOpportunityTrust(makeBaseOpportunity({
      trustDocument: { ...fx.trustDocument, sha256: '0'.repeat(64) },
    }), {
      trustEvaluationEnabled: true,
      referenceDate: REF,
    });
    assert.equal(res.overallStatus, 'UNVERIFIED_OR_PARTIAL');
    assert.equal(res.sourceResults[0].code, 'HASH_MISMATCH');
  });
});

await runTest('6. Trecho não localizado bloqueia localização (EXCERPT_NOT_LOCATED)', () => {
  const fx = makeTrustFixture('Manual Oficial Mondial PE-38 5L 900W. Limite máximo de 4/5 da cuba.');
  withTrustEnv(fx, ({ rbPath, keysPath, manifestPath, tmpDir }) => {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
    });
    const res = adapter.evaluateOpportunityTrust(makeBaseOpportunity({
      trustDocument: fx.trustDocument,
      trustEvidences: [{ ...fx.trustEvidences[0], literalExcerpt: 'Trecho inventado' }],
      trustClaims: fx.trustClaims,
    }), {
      trustEvaluationEnabled: true,
      referenceDate: REF,
    });
    assert.equal(res.overallStatus, 'UNVERIFIED_OR_PARTIAL');
    assert.equal(res.sourceResults[0].code, 'EXCERPT_NOT_LOCATED');
  });
});

await runTest('7. Fonte documental sem autenticidade comprovada mantém authenticity=false mesmo quando aprovada', () => {
  const fx = makeTrustFixture('Manual Oficial Mondial PE-38 5L 900W. Limite máximo de 4/5 da cuba.');
  withTrustEnv(fx, ({ rbPath, keysPath, manifestPath, tmpDir }) => {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
    });
    const res = adapter.evaluateOpportunityTrust(makeBaseOpportunity({
      trustDocument: fx.trustDocument,
      trustEvidences: fx.trustEvidences,
      trustClaims: fx.trustClaims,
    }), {
      trustEvaluationEnabled: true,
      referenceDate: REF,
    });
    assert.equal(res.authenticity, false);
    assert.equal(res.sourceResults[0].dimensions.authenticity, false);
  });
});

await runTest('8. Chave pública ausente ou inválida resulta em UNVERIFIED sem crash', () => {
  const fx = makeTrustFixture();
  withTrustEnv(fx, ({ rbPath, manifestPath, tmpDir }) => {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: path.join(tmpDir, 'missing-keys.json'),
      manifestPath,
      rollbackStatePath: rbPath,
    });
    const res = adapter.evaluateOpportunityTrust(makeBaseOpportunity({ trustDocument: fx.trustDocument }), {
      trustEvaluationEnabled: true,
    });
    assert.equal(res.overallStatus, 'UNVERIFIED');
    assert.equal(res.code, 'PUBLIC_KEYS_MISSING');
  });
});

await runTest('9. Tentativa de fornecer publicKeys/manifest pelo payload é bloqueada (PAYLOAD_TRUST_INJECTION_BLOCKED)', () => {
  const fx = makeTrustFixture();
  const opp = makeBaseOpportunity({ publicKeys: [fx.keys], trustDocument: fx.trustDocument });
  const res = evaluateOpportunityTrust(opp, { trustEvaluationEnabled: true });
  assert.equal(res.overallStatus, 'PAYLOAD_TRUST_INJECTION_BLOCKED');
  assert.equal(res.code, 'PAYLOAD_TRUST_INJECTION_BLOCKED');
});

await runTest('10. trust-adapter.js não importa nem expõe recoverRollbackState ou signManifestWithPrivateKey', () => {
  const adapterSource = fs.readFileSync(
    new URL('../trust/trust-adapter.js', import.meta.url),
    'utf8'
  );
  assert.equal(/import\s+[^;]*recoverRollbackState/.test(adapterSource), false);
  assert.equal(/import\s+[^;]*signManifestWithPrivateKey/.test(adapterSource), false);
});

await runTest('11. Falha/ausência de configuração operacional do núcleo não interrompe o planejador nem altera decisões', () => {
  const opp = makeBaseOpportunity();
  const baseline = scoreEditorialOpportunity(opp, { referenceDate: REF });
  const withTrustActive = scoreEditorialOpportunity(opp, {
    referenceDate: REF,
    trustEvaluationEnabled: true,
  });
  assert.equal(withTrustActive.score, baseline.score);
  assert.equal(withTrustActive.classification, baseline.classification);
  assert.equal(withTrustActive.evidenceQuality, baseline.evidenceQuality);
  assert.equal(withTrustActive.trustEvaluation.overallStatus, 'UNVERIFIED');
  assert.equal(withTrustActive.trustEvaluation.authenticity, false);
});

await runTest('12. Shadow Mode registra comparação observacional sem alterar decisões, inventário ou catálogo', () => {
  const product = { product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L', category: 'casa' };
  const opp = makeBaseOpportunity();
  const kb = { benefits: ['Segurança'], sources: opp.sources };

  resetShadowCache();
  const shadow = runEditorialShadowEvaluation({
    canonicalProduct: product,
    knowledge: kb,
    currentPlan: createEditorialPlan(product, kb),
    referenceDate: REF,
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({ inventorySummary: { totalArticles: 0, totalProducts: 0 }, opportunities: [] }),
    trustOptions: {
      trustEvaluationEnabled: true,
    },
  });
  assert.equal(shadow.executed, true);
  assert.equal(shadow.report.comparisons[0].newEngineClassification, 'PRODUZIR');
  assert.equal(shadow.report.comparisons[0].trustEvaluation.overallStatus, 'UNVERIFIED');
  assert.equal(shadow.report.comparisons[0].trustEvaluation.authenticity, false);
  assert.equal(shadow.report.comparisons[0].trustEvaluation.divergesFromCurrentDecision, true);
});

console.log(`\n📊 Resultado 4B.23: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
