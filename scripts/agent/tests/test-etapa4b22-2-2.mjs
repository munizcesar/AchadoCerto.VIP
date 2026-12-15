#!/usr/bin/env node
/**
 * test-etapa4b22-2-2.mjs — Correções dos Achados da Auditoria 4B.22.2.1
 * AchadoCerto.VIP — Etapa 4B.22.2.2
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b22-2-2.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  initializeRollbackState,
  recoverRollbackState,
  signRecoveryReference,
} from '../trust/rollback-state.js';
import {
  canonicalizeManifestPayload,
  signManifestWithPrivateKey,
  verifyManifest,
} from '../trust/registry-verifier.js';
import { evaluateIsolatedTrust } from '../trust/trust-evaluator.js';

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

function makeFixture(docBytesText, entryOverrides = {}) {
  const keys = makeKeys();
  const docHash = sha256(docBytesText);
  const entry = {
    registryEntryId: 'reg-1',
    documentId: 'doc-1',
    declaredIssuer: 'Mondial',
    originObserved: 'manuais.emondial.com',
    originApproved: 'manuais.emondial.com',
    allowedHosts: ['manuais.emondial.com'],
    issuerAuthenticated: false,
    documentIdentity: 'Manual PE-38',
    documentVersion: '1.0',
    expectedSha256: docHash,
    usageScope: 'safety',
    coveredModelsOrNorms: ['PE-38'],
    allowedClaimDomains: ['safety_spec'],
    freshnessPolicy: { category: 'manual', maxAgeDays: 365 },
    status: 'approved',
    approvedBy: 'editor',
    approvedAt: '2026-12-01T00:00:00Z',
    ...entryOverrides,
  };
  const manifest = signManifestWithPrivateKey({
    manifestId: 'm1',
    manifestVersion: 5,
    minAcceptedManifestVersion: 5,
    keyId: 'k1',
    keyVersion: 1,
    revokedKeyIds: [],
    signedAt: '2026-12-02T00:00:00Z',
    entries: [entry],
  }, keys.privateKeyPem);
  const document = {
    documentId: 'doc-1',
    sourceId: 's1',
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
  const evidence = {
    evidenceId: 'ev-1',
    documentId: 'doc-1',
    documentSha256: docHash,
    page: 1,
    section: 'Segurança',
    literalExcerpt: 'Limite máximo de 4/5 da cuba.',
    extractionMethod: 'human_curated',
    reviewState: 'human_verified',
    reviewedBy: 'editor',
    reviewedAt: '2026-12-02T00:00:00Z',
  };
  const claim = {
    claimId: 'c1',
    domain: 'safety_spec',
    text: 'Limite da cuba 4/5',
    requiresProof: true,
    evidenceIds: ['ev-1'],
  };
  return { keys, manifest, document, evidence, claim };
}

function withRollback(manifestId, minVersion, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-4b2222-'));
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    assert.equal(initializeRollbackState(rbPath, { manifestId, minAcceptedManifestVersion: minVersion }).ok, true);
    return fn(rbPath, tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('\n🧪 ETAPA 4B.22.2.2 — CORREÇÕES DOS ACHADOS DA AUDITORIA\n');

await runTest('1. Documento legítimo com bytes e hash correspondentes é validado corretamente', () => {
  const realText = 'Manual PE-38 oficial. Limite máximo de 4/5 da cuba.';
  const fx = makeFixture(realText);
  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: fx.manifest,
      document: fx.document,
      documentBytes: Buffer.from(realText, 'utf8'),
      evidences: [fx.evidence],
      claims: [fx.claim],
      publicKeys: [fx.keys],
      rollbackStatePath: rb,
      referenceDate: REF,
    });
    assert.equal(res.ok, true);
    assert.equal(res.decision.dimensions.contentHashVerified, true);
    assert.equal(res.decision.dimensions.excerptLocated, true);
    assert.equal(res.decision.dimensions.editorialSupport, true);
    assert.equal(res.decision.dimensions.authenticity, false);
  });
});

await runTest('2. Conteúdo fabricado com hash de documento legítimo é rejeitado', () => {
  const realText = 'Manual PE-38 oficial. Não possui função air fryer.';
  const fx = makeFixture(realText, { extractedTextSha256: sha256(realText) });
  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: fx.manifest,
      document: fx.document,
      documentContent: 'Conteúdo fabricado: Limite máximo de 4/5 da cuba.',
      evidences: [fx.evidence],
      claims: [fx.claim],
      publicKeys: [fx.keys],
      rollbackStatePath: rb,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CONTENT_HASH_MISMATCH');
  });
});

await runTest('3. Texto extraído sem hash aprovado (sem extractedTextSha256 nem documentBytes) é rejeitado', () => {
  const realText = 'Manual PE-38 oficial. Limite máximo de 4/5 da cuba.';
  const fx = makeFixture(realText); // sem extractedTextSha256
  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: fx.manifest,
      document: fx.document,
      documentContent: realText,
      evidences: [fx.evidence],
      claims: [fx.claim],
      publicKeys: [fx.keys],
      rollbackStatePath: rb,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CONTENT_HASH_UNVERIFIED');
  });
});

await runTest('4. Texto extraído com hash aprovado (extractedTextSha256) e vínculo válido funciona corretamente', () => {
  const pdfBinary = '%PDF-1.7-BYTES-SIMULADOS';
  const extractedText = 'Manual PE-38 extraído. Limite máximo de 4/5 da cuba.';
  const fx = makeFixture(pdfBinary, { extractedTextSha256: sha256(extractedText) });
  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: fx.manifest,
      document: fx.document,
      documentContent: extractedText,
      evidences: [fx.evidence],
      claims: [fx.claim],
      publicKeys: [fx.keys],
      rollbackStatePath: rb,
      referenceDate: REF,
    });
    assert.equal(res.ok, true);
    assert.equal(res.decision.dimensions.contentHashVerified, true);
    assert.equal(res.decision.dimensions.excerptLocated, true);
  });
});

await runTest('5. Estado de rollback corrompido não permite downgrade abaixo da referência assinada', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-corrupt-'));
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    const keys = makeKeys();
    const recRef = signRecoveryReference({
      manifestId: 'm1',
      trustedMinVersion: 5,
      issuedAt: '2026-12-03T10:00:00Z',
      keyId: keys.keyId,
      keyVersion: keys.keyVersion,
    }, keys.privateKeyPem);
    fs.writeFileSync(rbPath, '{corrupted');
    const rec = recoverRollbackState(rbPath, {
      manifestId: 'm1',
      minAcceptedManifestVersion: 1,
      callerRole: 'manual_admin_recovery',
      recoveryReference: recRef,
      publicKeys: [keys],
      operatorReason: 'Tentativa de downgrade após corrupção',
    });
    assert.equal(rec.ok, false);
    assert.equal(rec.code, 'ROLLBACK_DOWNGRADE_BLOCKED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('6. Estado ausente não permite recuperação insegura para versão 1 sem referência externa', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-missing-'));
  const rbPath = path.join(tmpDir, 'missing.json');
  try {
    const rec = recoverRollbackState(rbPath, {
      manifestId: 'm1',
      minAcceptedManifestVersion: 1,
      callerRole: 'manual_admin_recovery',
      operatorReason: 'Reset sem referência externa',
    });
    assert.equal(rec.ok, false);
    assert.equal(rec.code, 'RECOVERY_TRUSTED_REFERENCE_REQUIRED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('7. Recuperação sem referência externa confiável é bloqueada mesmo com operatorReason', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-noref-'));
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    initializeRollbackState(rbPath, { manifestId: 'm1', minAcceptedManifestVersion: 5 });
    const rec = recoverRollbackState(rbPath, {
      manifestId: 'm1',
      minAcceptedManifestVersion: 5,
      callerRole: 'manual_admin_recovery',
      operatorReason: 'Operador tentando recuperar sem referência',
    });
    assert.equal(rec.ok, false);
    assert.equal(rec.code, 'RECOVERY_TRUSTED_REFERENCE_REQUIRED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('8. Chaves NFC/NFD equivalentes em objetos aninhados são rejeitadas explicitamente', () => {
  const nfcKey = 'Segurança'.normalize('NFC');
  const nfdKey = 'Segurança'.normalize('NFD');

  assert.throws(
    () => canonicalizeManifestPayload({ manifestId: 'm1', nested: { [nfcKey]: 1, [nfdKey]: 2 } }),
    /Colisão de chaves/
  );

  const keys = makeKeys();
  const base = makeFixture('doc').manifest;
  // Monta manifesto com colisão em subnível e assinatura qualquer para testar rejeição na canonicalização
  const collidingManifest = {
    ...base,
    entries: [{
      ...base.entries[0],
      restrictions: { deep: { [nfcKey]: 'A', [nfdKey]: 'B' } },
    }],
  };

  withRollback(base.manifestId, 5, (rb) => {
    const check = verifyManifest(collidingManifest, { publicKeys: [keys], rollbackStatePath: rb });
    assert.equal(check.valid, false);
    assert.equal(check.code, 'CANONICALIZATION_KEY_COLLISION');
  });
});

await runTest('9. Chaves normais sem colisão continuam funcionando normalmente', () => {
  const fx = makeFixture('doc');
  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const check = verifyManifest(fx.manifest, { publicKeys: [fx.keys], rollbackStatePath: rb });
    assert.equal(check.valid, true);
    assert.equal(check.code, 'MANIFEST_VERIFIED');
  });
});

console.log(`\n📊 Resultado 4B.22.2.2: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
