#!/usr/bin/env node
/**
 * test-etapa4b22.mjs — Testes do Núcleo de Confiança Isolado
 * AchadoCerto.VIP — Etapa 4B.22
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b22.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  validateEvidenceRecord,
  validateManifestHeader,
  validateRegistryEntry,
} from '../trust/schemas.js';
import {
  initializeRollbackState,
  readRollbackState,
  recoverRollbackState,
  signRecoveryReference,
} from '../trust/rollback-state.js';
import {
  signManifestWithPrivateKey,
  verifyManifest,
} from '../trust/registry-verifier.js';
import {
  evaluateConfigurableFreshness,
  evaluateIsolatedTrust,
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

function makeDisposableKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    keyId: 'test-ed25519-key',
    keyVersion: 1,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function makeFixture(docHash, overrides = {}) {
  const entry = {
    registryEntryId: 'reg-pe38-v1',
    documentId: 'doc-pe38-v1',
    declaredIssuer: 'Mondial Eletrodomésticos',
    originObserved: 'manuais.emondial.com',
    originApproved: 'manuais.emondial.com',
    issuerAuthenticated: false,
    documentIdentity: 'Manual Oficial Mondial PE-38',
    documentVersion: '1.0',
    expectedSha256: docHash,
    usageScope: 'technical_and_safety',
    coveredModelsOrNorms: ['PE-38'],
    allowedClaimDomains: ['safety_spec', 'technical_spec'],
    restrictions: 'Apenas PE-38',
    freshnessPolicy: { category: 'manufacturer_manual', maxAgeDays: 1095 },
    status: 'approved',
    approvedBy: 'editor-chefe',
    approvedAt: '2026-12-01T10:00:00Z',
    ...(overrides.entry || {}),
  };

  const manifestUnsigned = {
    manifestId: 'achadocerto-test-manifest',
    manifestVersion: 2,
    minAcceptedManifestVersion: 2,
    keyId: 'test-ed25519-key',
    keyVersion: 1,
    revokedKeyIds: [],
    signedAt: '2026-12-02T10:00:00Z',
    entries: [entry, ...(overrides.extraEntries || [])],
    ...(overrides.manifest || {}),
  };

  const document = {
    documentId: 'doc-pe38-v1',
    sourceId: 'src-pe38',
    originObserved: { url: 'https://manuais.emondial.com/pe38.pdf', domain: 'manuais.emondial.com' },
    originApproved: 'manuais.emondial.com',
    issuerAuthenticated: false,
    documentIdentity: 'Manual Oficial Mondial PE-38',
    documentVersion: '1.0',
    sha256: docHash,
    publishedAt: '2026-11-01',
    ...(overrides.document || {}),
  };

  const evidence = {
    evidenceId: 'ev-1',
    documentId: 'doc-pe38-v1',
    documentSha256: docHash,
    page: 7,
    section: 'Segurança',
    literalExcerpt: 'Limite máximo de 4/5 da cuba.',
    extractionMethod: 'human_curated',
    reviewState: 'human_verified',
    reviewedBy: 'editor-chefe',
    reviewedAt: '2026-12-02T11:00:00Z',
    ...(overrides.evidence || {}),
  };

  const claim = {
    claimId: 'claim-1',
    domain: 'safety_spec',
    text: 'A cuba da Mondial PE-38 tem limite de 4/5.',
    requiresProof: true,
    evidenceIds: ['ev-1'],
    ...(overrides.claim || {}),
  };

  return { entry, manifestUnsigned, document, evidence, claim };
}

function withTempRollbackState(manifestId, minVersion, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-4b22-'));
  const statePath = path.join(tmpDir, 'rollback-state.json');
  try {
    const init = initializeRollbackState(statePath, { manifestId, minAcceptedManifestVersion: minVersion });
    assert.equal(init.ok, true);
    return fn(statePath, tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('\n🧪 ETAPA 4B.22 — TESTES DO NÚCLEO DE CONFIANÇA ISOLADO\n');

// 1. Manifesto válido
await runTest('1. Manifesto válido com assinatura Ed25519 e estado anti-rollback é aceito (authenticity permanece false)', () => {
  const keys = makeDisposableKeys();
  const docContent = 'Manual PE-38 conteúdo íntegro. Limite máximo de 4/5 da cuba.';
  const docHash = sha256(docContent);
  const fx = makeFixture(docHash);
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const res = evaluateIsolatedTrust({
      manifest,
      document: fx.document,
      documentBytes: Buffer.from(docContent, 'utf8'),
      evidences: [fx.evidence],
      claims: [fx.claim],
      targetModelOrNorm: 'PE-38',
      publicKeys: [keys],
      rollbackStatePath: statePath,
      referenceDate: REF,
    });
    assert.equal(res.ok, true);
    assert.equal(res.decision.dimensions.documentIntegrity, true);
    assert.equal(res.decision.dimensions.excerptLocated, true);
    assert.equal(res.decision.dimensions.provenance, true);
    assert.equal(res.decision.dimensions.editorialSupport, true);
    assert.equal(res.decision.dimensions.authenticity, false);
    assert.equal(res.decision.dimensions.humanReviewAuthenticated, false);
    assert.equal(res.decision.originStates.issuerAuthenticated, false);
  });
});

// 2. Assinatura inválida
await runTest('2. Assinatura Ed25519 inválida é rejeitada (INVALID_SIGNATURE)', () => {
  const keys = makeDisposableKeys();
  const otherKeys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash);
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, otherKeys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const check = verifyManifest(manifest, { publicKeys: [keys], rollbackStatePath: statePath });
    assert.equal(check.valid, false);
    assert.equal(check.code, 'INVALID_SIGNATURE');
  });
});

// 3. Manifesto alterado após assinatura
await runTest('3. Manifesto alterado após assinatura é rejeitado (INVALID_SIGNATURE)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash);
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);
  manifest.entries[0].expectedSha256 = '0'.repeat(64);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const check = verifyManifest(manifest, { publicKeys: [keys], rollbackStatePath: statePath });
    assert.equal(check.valid, false);
    assert.equal(check.code, 'INVALID_SIGNATURE');
  });
});

// 4. Chave revogada
await runTest('4. Chave presente em revokedKeyIds é rejeitada (KEY_REVOKED)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash, { manifest: { revokedKeyIds: ['test-ed25519-key'] } });
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const check = verifyManifest(manifest, { publicKeys: [keys], rollbackStatePath: statePath });
    assert.equal(check.valid, false);
    assert.equal(check.code, 'KEY_REVOKED');
  });
});

// 5. Versão inferior à mínima aceita
await runTest('5. Versão inferior à mínima aceita no estado externo é rejeitada (ROLLBACK_REJECTED)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash, { manifest: { manifestVersion: 2, minAcceptedManifestVersion: 2 } });
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 5, (statePath) => {
    const check = verifyManifest(manifest, { publicKeys: [keys], rollbackStatePath: statePath });
    assert.equal(check.valid, false);
    assert.equal(check.code, 'ROLLBACK_REJECTED');
  });
});

// 6. Estado de rollback ausente ou corrompido
await runTest('6. Estado de rollback ausente ou corrompido bloqueia validação e exige recuperação explícita', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash);
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-rb-'));
  try {
    const missingPath = path.join(tmpDir, 'nao-existe.json');
    const missingRes = verifyManifest(manifest, { publicKeys: [keys], rollbackStatePath: missingPath });
    assert.equal(missingRes.valid, false);
    assert.equal(missingRes.code, 'ROLLBACK_STATE_MISSING');

    const corruptPath = path.join(tmpDir, 'corrupt.json');
    initializeRollbackState(corruptPath, { manifestId: manifest.manifestId, minAcceptedManifestVersion: 2 });
    const parsed = JSON.parse(fs.readFileSync(corruptPath, 'utf8'));
    parsed.minAcceptedManifestVersion = 1; // Adulteração sem atualizar stateChecksum
    fs.writeFileSync(corruptPath, JSON.stringify(parsed));

    const corruptRead = readRollbackState(corruptPath);
    assert.equal(corruptRead.ok, false);
    assert.equal(corruptRead.code, 'ROLLBACK_STATE_CORRUPTED');

    const recRef = signRecoveryReference({
      manifestId: manifest.manifestId,
      trustedMinVersion: 2,
      issuedAt: '2026-12-03T10:00:00Z',
      keyId: keys.keyId,
      keyVersion: keys.keyVersion,
    }, keys.privateKeyPem);
    const rec = recoverRollbackState(corruptPath, {
      manifestId: manifest.manifestId,
      minAcceptedManifestVersion: 2,
      callerRole: 'manual_admin_recovery',
      recoveryReference: recRef,
      publicKeys: [keys],
      operatorReason: 'Auditoria pós-corrupção',
    });
    assert.equal(rec.ok, true);
    assert.equal(verifyManifest(manifest, { publicKeys: [keys], rollbackStatePath: corruptPath }).valid, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 7. Hash divergente
await runTest('7. Documento com SHA-256 divergente do manifesto é rejeitado (HASH_MISMATCH)', () => {
  const keys = makeDisposableKeys();
  const fx = makeFixture(sha256('original'), { document: { sha256: sha256('adulterado') } });
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const res = evaluateIsolatedTrust({
      manifest,
      document: fx.document,
      publicKeys: [keys],
      rollbackStatePath: statePath,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'HASH_MISMATCH');
  });
});

// 8. Documento sem aprovação granular
await runTest('8. Documento sem aprovação granular (mesmo em domínio aprovado) é rejeitado (DOCUMENT_NOT_APPROVED)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('outro pdf no mesmo dominio');
  const fx = makeFixture(docHash, { document: { documentId: 'doc-nao-aprovado' } });
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const res = evaluateIsolatedTrust({
      manifest,
      document: fx.document,
      publicKeys: [keys],
      rollbackStatePath: statePath,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'DOCUMENT_NOT_APPROVED');
  });
});

// 9. Documento substituído ou revogado
await runTest('9. Documento revogado ou substituído é rejeitado (DOCUMENT_REVOKED / DOCUMENT_SUPERSEDED)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fxRev = makeFixture(docHash, {
    entry: { status: 'revoked', revokedAt: '2026-12-02T12:00:00Z', revocationReason: 'Descontinuado' },
  });
  const manRev = signManifestWithPrivateKey(fxRev.manifestUnsigned, keys.privateKeyPem);

  const fxSup = makeFixture(docHash, {
    entry: { status: 'superseded', supersededByRegistryEntryId: 'reg-pe38-v2' },
  });
  const manSup = signManifestWithPrivateKey(fxSup.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manRev.manifestId, 2, (statePath) => {
    const resRev = evaluateIsolatedTrust({ manifest: manRev, document: fxRev.document, publicKeys: [keys], rollbackStatePath: statePath, referenceDate: REF });
    assert.equal(resRev.ok, false);
    assert.equal(resRev.code, 'DOCUMENT_REVOKED');

    const resSup = evaluateIsolatedTrust({ manifest: manSup, document: fxSup.document, publicKeys: [keys], rollbackStatePath: statePath, referenceDate: REF });
    assert.equal(resSup.ok, false);
    assert.equal(resSup.code, 'DOCUMENT_SUPERSEDED');
  });
});

// 10. Evidência associada a outro hash
await runTest('10. Evidência vinculada a SHA-256 diferente do documento é rejeitada (EVIDENCE_HASH_MISMATCH)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash, { evidence: { documentSha256: 'a'.repeat(64) } });
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const res = evaluateIsolatedTrust({
      manifest,
      document: fx.document,
      evidences: [fx.evidence],
      claims: [fx.claim],
      publicKeys: [keys],
      rollbackStatePath: statePath,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'EVIDENCE_HASH_MISMATCH');
  });
});

// 11. Evidência automática tentando se passar por humana
await runTest('11. Evidência com extração automática marcada como human_verified é bloqueada', () => {
  const check = validateEvidenceRecord({
    evidenceId: 'ev-auto',
    documentId: 'doc-pe38-v1',
    documentSha256: sha256('doc'),
    section: 'Resumo',
    literalExcerpt: 'Texto extraído',
    extractionMethod: 'auto_lexical',
    reviewState: 'human_verified',
    reviewedBy: 'bot',
    reviewedAt: '2026-12-02T10:00:00Z',
  });
  assert.equal(check.valid, false);
  assert.ok(check.errors.some(e => e.includes('Extração automática')));
});

// 12. Modelo incompatível
await runTest('12. Modelo incompatível com o escopo aprovado é rejeitado (MODEL_INCOMPATIBLE)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash);
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const res = evaluateIsolatedTrust({
      manifest,
      document: fx.document,
      targetModelOrNorm: 'PE-10',
      publicKeys: [keys],
      rollbackStatePath: statePath,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'MODEL_INCOMPATIBLE');
  });
});

// 13. Afirmação fora do escopo permitido
await runTest('13. Afirmação fora de allowedClaimDomains é rejeitada (CLAIM_OUT_OF_SCOPE)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash, { claim: { domain: 'health_efficacy' } });
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const res = evaluateIsolatedTrust({
      manifest,
      document: fx.document,
      evidences: [fx.evidence],
      claims: [fx.claim],
      publicKeys: [keys],
      rollbackStatePath: statePath,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CLAIM_OUT_OF_SCOPE');
  });
});

// 14. Campo comercial proibido
await runTest('14. Campos comerciais proibidos (price, commission) são bloqueados nos schemas', () => {
  const c1 = validateRegistryEntry({ ...makeFixture(sha256('d')).entry, price: 299.9 });
  assert.equal(c1.valid, false);
  assert.equal(c1.code, 'FORBIDDEN_COMMERCIAL_FIELD');

  const c2 = validateManifestHeader({ ...makeFixture(sha256('d')).manifestUnsigned, signature: 'sig', commissionRate: 12 });
  assert.equal(c2.valid, false);
  assert.equal(c2.code, 'FORBIDDEN_COMMERCIAL_FIELD');
});

// 15. Origem observada sem aprovação
await runTest('15. Origem observada divergente do domínio aprovado é rejeitada (ORIGIN_NOT_APPROVED)', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash, {
    document: { originObserved: { url: 'https://blog-falso.xyz/pe38.pdf', domain: 'blog-falso.xyz' } },
  });
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const res = evaluateIsolatedTrust({
      manifest,
      document: fx.document,
      publicKeys: [keys],
      rollbackStatePath: statePath,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'ORIGIN_NOT_APPROVED');
  });
});

// 16. Tentativa de promover autenticidade sem prova externa + validade UNKNOWN sem data
await runTest('16. Tentativa de promover issuerAuthenticated=true é bloqueada e ausência de data resulta em UNKNOWN', () => {
  const keys = makeDisposableKeys();
  const docHash = sha256('doc');
  const fx = makeFixture(docHash, { document: { issuerAuthenticated: true } });
  const manifest = signManifestWithPrivateKey(fx.manifestUnsigned, keys.privateKeyPem);

  withTempRollbackState(manifest.manifestId, 2, (statePath) => {
    const res = evaluateIsolatedTrust({
      manifest,
      document: fx.document,
      publicKeys: [keys],
      rollbackStatePath: statePath,
      referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'EXTERNAL_ISSUER_AUTH_UNAVAILABLE');
    assert.equal(res.decision.dimensions.authenticity, false);
  });

  const noDateFreshness = evaluateConfigurableFreshness(
    { publishedAt: null },
    { freshnessPolicy: { category: 'manufacturer_manual', maxAgeDays: 1095 } },
    { referenceDate: REF }
  );
  assert.equal(noDateFreshness.status, 'UNKNOWN');
});

console.log(`\n📊 Resultado 4B.22: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
