#!/usr/bin/env node
/**
 * test-etapa4b22-2-4.mjs — Correção das Ressalvas da Auditoria 4B.22.2.3
 * AchadoCerto.VIP — Etapa 4B.22.2.4
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b22-2-4.mjs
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
import { signManifestWithPrivateKey } from '../trust/registry-verifier.js';
import {
  evaluateIsolatedTrust,
  PAGES_SERIALIZATION_FORMAT_VERSION,
  serializePagesForHash,
} from '../trust/trust-evaluator.js';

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

function makePageFixture(pages, entryOverrides = {}) {
  const keys = makeKeys();
  const docHash = sha256('PDF-BINARY');
  const pagesHash = sha256(serializePagesForHash(pages));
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
    extractedTextSha256: pagesHash,
    extractionFormatVersion: PAGES_SERIALIZATION_FORMAT_VERSION,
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
    page: pages[0].page,
    section: pages[0].section,
    literalExcerpt: pages[0].text,
    extractionMethod: 'human_curated',
    reviewState: 'human_verified',
    reviewedBy: 'editor',
    reviewedAt: '2026-12-02T00:00:00Z',
  };
  const claim = {
    claimId: 'c1',
    domain: 'safety_spec',
    text: 'Tensão 127V',
    requiresProof: true,
    evidenceIds: ['ev-1'],
  };
  return { keys, manifest, document, evidence, claim };
}

function withRollback(manifestId, minVersion, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-4b2224-'));
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    assert.equal(initializeRollbackState(rbPath, { manifestId, minAcceptedManifestVersion: minVersion }).ok, true);
    return fn(rbPath, tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('\n🧪 ETAPA 4B.22.2.4 — CORREÇÃO DAS RESSALVAS DA AUDITORIA\n');

await runTest('1. Mesmo texto com page alterado é rejeitado (CONTENT_HASH_MISMATCH)', () => {
  const origPages = [{ page: 1, section: 'Segurança', text: 'Tensão nominal 127V.' }];
  const fx = makePageFixture(origPages);
  const tamperedPages = [{ page: 99, section: 'Segurança', text: 'Tensão nominal 127V.' }];
  const tamperedEv = { ...fx.evidence, page: 99 };

  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: fx.manifest, document: fx.document, documentPages: tamperedPages,
      evidences: [tamperedEv], claims: [fx.claim], publicKeys: [fx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CONTENT_HASH_MISMATCH');
  });
});

await runTest('2. Mesmo texto com section alterado é rejeitado (CONTENT_HASH_MISMATCH)', () => {
  const origPages = [{ page: 1, section: 'Segurança', text: 'Tensão nominal 127V.' }];
  const fx = makePageFixture(origPages);
  const tamperedPages = [{ page: 1, section: 'Seção Falsa', text: 'Tensão nominal 127V.' }];
  const tamperedEv = { ...fx.evidence, section: 'Seção Falsa' };

  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: fx.manifest, document: fx.document, documentPages: tamperedPages,
      evidences: [tamperedEv], claims: [fx.claim], publicKeys: [fx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CONTENT_HASH_MISMATCH');
  });
});

await runTest('3. Campos concatenados de forma ambígua não colidem e estrutura inválida é rejeitada', () => {
  const pA = [{ page: 1, section: 'A\nB', text: 'C' }];
  const pB = [{ page: 1, section: 'A', text: 'B\nC' }];
  assert.notEqual(sha256(serializePagesForHash(pA)), sha256(serializePagesForHash(pB)));

  const fx = makePageFixture(pA);
  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const badRes = evaluateIsolatedTrust({
      manifest: fx.manifest, document: fx.document,
      documentPages: ['string sem estrutura'],
      evidences: [fx.evidence], claims: [fx.claim], publicKeys: [fx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.code, 'PAGES_STRUCTURE_INVALID');
  });
});

await runTest('4. Páginas válidas e inalteradas são aprovadas com contentHashVerified=true e excerptLocated=true', () => {
  const pages = [{ page: 1, section: 'Segurança', text: 'Tensão nominal 127V.' }];
  const fx = makePageFixture(pages);
  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: fx.manifest, document: fx.document, documentPages: pages,
      evidences: [fx.evidence], claims: [fx.claim], publicKeys: [fx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, true);
    assert.equal(res.decision.dimensions.contentHashVerified, true);
    assert.equal(res.decision.dimensions.excerptLocated, true);
    assert.equal(res.decision.dimensions.authenticity, false);
  });
});

await runTest('5. Alteração de extractionFormatVersion no manifesto é detectada (EXTRACTION_FORMAT_VERSION_MISMATCH)', () => {
  const pages = [{ page: 1, section: 'Segurança', text: 'Tensão nominal 127V.' }];
  const fx = makePageFixture(pages, { extractionFormatVersion: 'pages-v0-legacy' });
  withRollback(fx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: fx.manifest, document: fx.document, documentPages: pages,
      evidences: [fx.evidence], claims: [fx.claim], publicKeys: [fx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'EXTRACTION_FORMAT_VERSION_MISMATCH');
  });
});

await runTest('6. Chamador automático tentando executar recuperação é bloqueado (RECOVERY_AUTOMATED_CALLER_BLOCKED)', () => {
  const keys = makeKeys();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-auto-'));
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    const recRef = signRecoveryReference({
      manifestId: 'm1', trustedMinVersion: 5, issuedAt: '2026-12-03T10:00:00Z', keyId: keys.keyId, keyVersion: keys.keyVersion,
    }, keys.privateKeyPem);
    const res = recoverRollbackState(rbPath, {
      manifestId: 'm1',
      minAcceptedManifestVersion: 5,
      callerRole: 'pipeline_auto',
      isAutomatedPipeline: true,
      recoveryReference: recRef,
      publicKeys: [keys],
      operatorReason: 'Tentativa automática',
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'RECOVERY_AUTOMATED_CALLER_BLOCKED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('7. Recuperação sem referência independente assinada (ou assinatura inválida) é bloqueada', () => {
  const keys = makeKeys();
  const otherKeys = makeKeys();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-badref-'));
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    const noRef = recoverRollbackState(rbPath, {
      manifestId: 'm1', minAcceptedManifestVersion: 5, callerRole: 'manual_admin_recovery', operatorReason: 'Sem ref',
    });
    assert.equal(noRef.ok, false);
    assert.equal(noRef.code, 'RECOVERY_TRUSTED_REFERENCE_REQUIRED');

    const badSigRef = signRecoveryReference({
      manifestId: 'm1', trustedMinVersion: 5, issuedAt: '2026-12-03T10:00:00Z', keyId: keys.keyId, keyVersion: keys.keyVersion,
    }, otherKeys.privateKeyPem);
    const badSigRes = recoverRollbackState(rbPath, {
      manifestId: 'm1', minAcceptedManifestVersion: 5, callerRole: 'manual_admin_recovery',
      recoveryReference: badSigRef, publicKeys: [keys], operatorReason: 'Assinatura inválida',
    });
    assert.equal(badSigRes.ok, false);
    assert.equal(badSigRes.code, 'RECOVERY_REFERENCE_INVALID_SIGNATURE');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('8. Recuperação administrativa com referência assinada válida funciona e bloqueia downgrade', () => {
  const keys = makeKeys();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-ok-'));
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    fs.writeFileSync(rbPath, '{corrupted');
    const recRef = signRecoveryReference({
      manifestId: 'm1', trustedMinVersion: 5, issuedAt: '2026-12-03T10:00:00Z', keyId: keys.keyId, keyVersion: keys.keyVersion,
    }, keys.privateKeyPem);

    const downgrade = recoverRollbackState(rbPath, {
      manifestId: 'm1', minAcceptedManifestVersion: 3, callerRole: 'manual_admin_recovery',
      recoveryReference: recRef, publicKeys: [keys], operatorReason: 'Downgrade bloqueado',
    });
    assert.equal(downgrade.ok, false);
    assert.equal(downgrade.code, 'ROLLBACK_DOWNGRADE_BLOCKED');

    const okRec = recoverRollbackState(rbPath, {
      manifestId: 'm1', minAcceptedManifestVersion: 5, callerRole: 'manual_admin_recovery',
      recoveryReference: recRef, publicKeys: [keys], operatorReason: 'Recuperação administrativa auditada',
    });
    assert.equal(okRec.ok, true);
    assert.equal(okRec.state.minAcceptedManifestVersion, 5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('9. Regressão: páginas com Unicode NFC/NFD e texto preservado mantêm comportamento determinístico', () => {
  const pagesNfc = [{ page: 1, section: 'Segurança'.normalize('NFC'), text: 'Proteção térmica.' }];
  const pagesNfd = [{ page: 1, section: 'Segurança'.normalize('NFD'), text: 'Proteção térmica.' }];
  assert.equal(sha256(serializePagesForHash(pagesNfc)), sha256(serializePagesForHash(pagesNfd)));
});

console.log(`\n📊 Resultado 4B.22.2.4: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
