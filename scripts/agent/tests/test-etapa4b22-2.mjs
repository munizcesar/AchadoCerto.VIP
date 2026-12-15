#!/usr/bin/env node
/**
 * test-etapa4b22-2.mjs — Testes Adversariais das Correções 4B.22.1 (Núcleo de Confiança)
 * AchadoCerto.VIP — Etapa 4B.22.2
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b22-2.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  validateManifestHeader,
  validateRegistryEntry,
} from '../trust/schemas.js';
import {
  initializeRollbackState,
  recoverRollbackState,
  signRecoveryReference,
  verifyAndAdvanceRollbackState,
} from '../trust/rollback-state.js';
import {
  canonicalizeManifestPayload,
  resolveGranularDocumentApproval,
  signManifestWithPrivateKey,
  verifyManifest,
} from '../trust/registry-verifier.js';
import {
  evaluateIsolatedTrust,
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

function makeDisposableKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    keyId: 'test-ed25519-key',
    keyVersion: 1,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function buildContext(docText = 'Manual Oficial Mondial PE-38. Limite máximo de 4/5 da cuba.', overrides = {}) {
  const keys = makeDisposableKeys();
  const docHash = sha256(docText);
  const entry = {
    registryEntryId: 'reg-pe38-v1',
    documentId: 'doc-pe38-v1',
    declaredIssuer: 'Mondial Eletrodomésticos',
    originObserved: 'manuais.emondial.com',
    originApproved: 'manuais.emondial.com',
    allowedHosts: ['manuais.emondial.com'],
    issuerAuthenticated: false,
    documentIdentity: 'Manual Oficial Mondial PE-38',
    documentVersion: '1.0',
    expectedSha256: docHash,
    extractedTextSha256: docHash,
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
    manifestVersion: 5,
    minAcceptedManifestVersion: 5,
    keyId: 'test-ed25519-key',
    keyVersion: 1,
    revokedKeyIds: [],
    signedAt: '2026-12-02T10:00:00Z',
    entries: overrides.entries || [entry],
    ...(overrides.manifest || {}),
  };
  const manifest = signManifestWithPrivateKey(manifestUnsigned, keys.privateKeyPem);
  const document = {
    documentId: 'doc-pe38-v1',
    sourceId: 'src-pe38',
    originObserved: {
      url: 'https://manuais.emondial.com/pe38.pdf',
      domain: 'manuais.emondial.com',
      redirectChain: ['https://manuais.emondial.com/pe38.pdf'],
    },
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
    page: 1,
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
  return { keys, docHash, docText, entry, manifest, document, evidence, claim };
}

function withRollback(manifestId, minVersion, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adv-4b222-'));
  const statePath = path.join(tmpDir, 'rb.json');
  try {
    const init = initializeRollbackState(statePath, { manifestId, minAcceptedManifestVersion: minVersion });
    assert.equal(init.ok, true);
    return fn(statePath, tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log('\n🧪 ETAPA 4B.22.2 — 25 TESTES ADVERSARIAIS DO NÚCLEO DE CONFIANÇA\n');

// 1. Trecho inventado com hash válido
await runTest('1. Trecho inventado com hash válido é rejeitado (EXCERPT_NOT_LOCATED)', () => {
  const ctx = buildContext('Manual Oficial Mondial PE-38. Limite máximo de 4/5 da cuba.', {
    evidence: { literalExcerpt: 'Trecho completamente inventado pelo chamador.' },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'EXCERPT_NOT_LOCATED');
  });
});

// 2. Página inexistente com hash válido
await runTest('2. Página inexistente com hash válido é rejeitada (EXCERPT_PAGE_MISSING)', () => {
  const pages = [{ page: 1, section: 'Segurança', text: 'Limite máximo de 4/5 da cuba.' }];
  const ctx = buildContext('Manual PE-38 página 1.', {
    entry: { extractedTextSha256: sha256(serializePagesForHash(pages)) },
    evidence: { page: 999 },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document,
      documentPages: pages,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'EXCERPT_PAGE_MISSING');
  });
});

// 3. Trecho real de outro documento
await runTest('3. Trecho real de outro documento é rejeitado (EVIDENCE_DOCUMENT_MISMATCH / EXCERPT_NOT_LOCATED)', () => {
  const ctx = buildContext('Manual PE-38 texto real.', {
    evidence: { documentId: 'doc-outro-manual' },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'EVIDENCE_DOCUMENT_MISMATCH');
  });
});

// 4. Trecho alterado em relação ao documento
await runTest('4. Trecho alterado em relação ao documento é rejeitado (EXCERPT_NOT_LOCATED)', () => {
  const ctx = buildContext('Manual Oficial Mondial PE-38. Limite máximo de 4/5 da cuba.', {
    evidence: { literalExcerpt: 'Limite máximo de 5/5 da cuba.' },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'EXCERPT_NOT_LOCATED');
  });
});

// 5. Evidência sem texto documental disponível
await runTest('5. Evidência sem texto documental disponível fica excerptUnverified (excerptLocated=false, INSUFICIENTE)', () => {
  const ctx = buildContext();
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, true);
    assert.equal(res.decision.dimensions.contentHashVerified, false);
    assert.equal(res.decision.dimensions.excerptLocated, false);
    assert.equal(res.decision.dimensions.editorialSupport, false);
    assert.equal(res.decision.evidenceStates[0].locationStatus, 'excerptUnverified');
    assert.equal(res.decision.evidenceQuality, 'INSUFICIENTE');
    assert.equal(res.decision.allowedStage, 'UNCONFIRMED_EVIDENCE');
  });
});

// 6. human_verified autodeclarado
await runTest('6. human_verified autodeclarado mantém humanReviewAuthenticated=false e não promove revisão', () => {
  const ctx = buildContext();
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, true);
    assert.equal(res.decision.dimensions.humanReviewAuthenticated, false);
    assert.equal(res.decision.evidenceReviewSummary.hasAuthenticatedHumanReview, false);
    assert.equal(res.decision.allowedStage, 'BRIEFING_ONLY');
  });
});

// 7. Revisor e data fornecidos sem autenticação
await runTest('7. Revisor e data fornecidos sem autenticação são marcados como não autenticados', () => {
  const ctx = buildContext('Manual Oficial Mondial PE-38. Limite máximo de 4/5 da cuba.', {
    evidence: { reviewedBy: 'revisor-forjado', reviewedAt: '2026-12-02T11:00:00Z' },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.decision.evidenceStates[0].reviewAuthenticated, false);
    assert.equal(res.decision.dimensions.humanReviewAuthenticated, false);
  });
});

// 8. URL HTTP
await runTest('8. URL HTTP sem TLS é rejeitada (PROTOCOLO_NAO_HTTPS)', () => {
  const ctx = buildContext('Manual.', {
    document: { originObserved: { url: 'http://manuais.emondial.com/pe38.pdf', domain: 'manuais.emondial.com' } },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PROTOCOLO_NAO_HTTPS');
  });
});

// 9. URL com usuário e senha
await runTest('9. URL com credenciais embutidas é rejeitada (CREDENCIAL_EMBUTIDA_URL)', () => {
  const ctx = buildContext('Manual.', {
    document: { originObserved: { url: 'https://user:pass@manuais.emondial.com/pe38.pdf', domain: 'manuais.emondial.com' } },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CREDENCIAL_EMBUTIDA_URL');
  });
});

// 10. Porta não padrão
await runTest('10. URL com porta não padrão é rejeitada (PORTA_NAO_PADRAO)', () => {
  const ctx = buildContext('Manual.', {
    document: { originObserved: { url: 'https://manuais.emondial.com:8443/pe38.pdf', domain: 'manuais.emondial.com' } },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PORTA_NAO_PADRAO');
  });
});

// 11. Subdomínio não autorizado
await runTest('11. Subdomínio arbitrário não listado em allowedHosts é rejeitado (ORIGIN_NOT_APPROVED)', () => {
  const ctx = buildContext('Manual.', {
    document: { originObserved: { url: 'https://evil.manuais.emondial.com/pe38.pdf', domain: 'evil.manuais.emondial.com' } },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'ORIGIN_NOT_APPROVED');
  });
});

// 12. Domínio parecido com o oficial (homógrafo / punycode)
await runTest('12. Domínio visualmente semelhante ou punycode é rejeitado (HOST_SUSPEITO_OU_INVALIDO / ORIGIN_NOT_APPROVED)', () => {
  const ctx = buildContext('Manual.', {
    document: { originObserved: { url: 'https://xn--manuais-emondial-0qa.com/pe38.pdf', domain: 'xn--manuais-emondial-0qa.com' } },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.ok(res.code === 'HOST_SUSPEITO_OU_INVALIDO' || res.code === 'ORIGIN_NOT_APPROVED');
  });
});

// 13. Redirecionamento para host não autorizado
await runTest('13. Redirecionamento para host não autorizado é rejeitado (REDIRECT_TO_UNAUTHORIZED_HOST)', () => {
  const ctx = buildContext('Manual.', {
    document: {
      originObserved: {
        url: 'https://manuais.emondial.com/pe38.pdf',
        domain: 'manuais.emondial.com',
        redirectChain: ['https://manuais.emondial.com/pe38.pdf', 'https://terceiro-nao-autorizado.com/pe38.pdf'],
      },
    },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'REDIRECT_TO_UNAUTHORIZED_HOST');
  });
});

// 14. Manifesto com documentos duplicados em ordens diferentes
await runTest('14. Manifesto com documentId duplicado (approved+revoked em qualquer ordem) é bloqueado', () => {
  const ctx = buildContext('Manual.');
  const revEntry = { ...ctx.entry, registryEntryId: 'reg-rev', status: 'revoked', revokedAt: '2026-12-02T12:00:00Z', revocationReason: 'Revogado' };
  const manOrder1 = signManifestWithPrivateKey({ ...ctx.manifest, entries: [ctx.entry, revEntry] }, ctx.keys.privateKeyPem);
  const manOrder2 = signManifestWithPrivateKey({ ...ctx.manifest, entries: [revEntry, ctx.entry] }, ctx.keys.privateKeyPem);

  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    assert.equal(verifyManifest(manOrder1, { publicKeys: [ctx.keys], rollbackStatePath: rb }).valid, false);
    assert.equal(verifyManifest(manOrder2, { publicKeys: [ctx.keys], rollbackStatePath: rb }).valid, false);
    assert.equal(resolveGranularDocumentApproval(manOrder1, ctx.document).code, 'DOCUMENT_REVOKED');
    assert.equal(resolveGranularDocumentApproval(manOrder2, ctx.document).code, 'DOCUMENT_REVOKED');
  });
});

// 15. Afirmação com supportState: contradicted
await runTest('15. Afirmação com supportState: contradicted bloqueia decisão (CONTRADICTED)', () => {
  const ctx = buildContext('Manual Oficial Mondial PE-38. Limite máximo de 4/5 da cuba.', {
    claim: { supportState: 'contradicted' },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CONTRADICTED');
    assert.equal(res.decision.allowedStage, 'BLOCKED');
  });
});

// 16. Afirmação com contradictedByEvidenceIds
await runTest('16. Afirmação com contradictedByEvidenceIds não vazio bloqueia decisão (CONTRADICTED)', () => {
  const ctx = buildContext('Manual Oficial Mondial PE-38. Limite máximo de 4/5 da cuba.', {
    claim: { contradictedByEvidenceIds: ['ev-contra'] },
  });
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CONTRADICTED');
  });
});

// 17. Mutação profunda de TrustDecision
await runTest('17. TrustDecision é profundamente congelada (imutável) e não congela entrada do chamador', () => {
  const ctx = buildContext();
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, true);
    assert.throws(() => { res.decision.dimensions.authenticity = true; }, TypeError);
    assert.throws(() => { res.decision.originStates.issuerAuthenticated = true; }, TypeError);
    assert.throws(() => { res.decision.reasons.push('injetado'); }, TypeError);
    // Entrada do chamador continua não congelada
    assert.equal(Object.isFrozen(ctx.document), false);
  });
});

// 18. Recuperação anti-rollback com tentativa de downgrade
await runTest('18. recoverRollbackState bloqueia downgrade mesmo com operatorReason (ROLLBACK_DOWNGRADE_BLOCKED)', () => {
  const ctx = buildContext();
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const recRef = signRecoveryReference({
      manifestId: ctx.manifest.manifestId,
      trustedMinVersion: 5,
      issuedAt: '2026-12-03T10:00:00Z',
      keyId: ctx.keys.keyId,
      keyVersion: ctx.keys.keyVersion,
    }, ctx.keys.privateKeyPem);
    const rec = recoverRollbackState(rb, {
      manifestId: ctx.manifest.manifestId,
      minAcceptedManifestVersion: 2,
      callerRole: 'manual_admin_recovery',
      recoveryReference: recRef,
      publicKeys: [ctx.keys],
      operatorReason: 'Tentativa manual de downgrade',
    });
    assert.equal(rec.ok, false);
    assert.equal(rec.code, 'ROLLBACK_DOWNGRADE_BLOCKED');
  });
});

// 19. Arquivo de estado por symlink
await runTest('19. Arquivo de estado anti-rollback em symlink é bloqueado (ROLLBACK_SYMLINK_BLOCKED)', () => {
  const ctx = buildContext();
  const res = verifyManifest(ctx.manifest, {
    publicKeys: [ctx.keys],
    rollbackStatePath: 'mock-symlink.json',
  });
  assert.equal(res.valid, false);
  // Testando diretamente com fileSystem mockado para symlink independente de privilégios Windows
  const symRes = verifyAndAdvanceRollbackState('mock-symlink.json', ctx.manifest, {
    existsSync: () => true,
    lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => false }),
  });
  assert.equal(symRes.ok, false);
  assert.equal(symRes.code, 'ROLLBACK_SYMLINK_BLOCKED');
});

// 20. Duas atualizações concorrentes (lock contention)
await runTest('20. Atualização concorrente encontra lock ativo e é bloqueada (ROLLBACK_LOCK_CONTENTION)', () => {
  const ctx = buildContext();
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const lockPath = `${rb}.lock`;
    fs.writeFileSync(lockPath, '');
    try {
      const res = verifyAndAdvanceRollbackState(rb, ctx.manifest);
      assert.equal(res.ok, false);
      assert.equal(res.code, 'ROLLBACK_LOCK_CONTENTION');
    } finally {
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
    }
  });
});

// 21. Falha durante escrita atômica
await runTest('21. Falha durante escrita atômica retorna ROLLBACK_WRITE_FAILED e limpa temporários/lock', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-fail-'));
  const statePath = path.join(tmpDir, 'state.json');
  const createdFiles = new Set();
  const mockFs = {
    existsSync: (p) => createdFiles.has(p),
    mkdirSync: () => {},
    lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => true }),
    openSync: (p) => { createdFiles.add(p); return 1; },
    writeSync: () => { throw new Error('ENOSPC disk full'); },
    fsyncSync: () => {},
    closeSync: () => {},
    unlinkSync: (p) => { createdFiles.delete(p); },
    renameSync: () => {},
  };
  try {
    const res = initializeRollbackState(statePath, { manifestId: 'm1', minAcceptedManifestVersion: 1 }, mockFs);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'ROLLBACK_WRITE_FAILED');
    assert.equal(createdFiles.size, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 22. Unicode equivalente em diferentes formas (NFC vs NFD)
await runTest('22. Canonicalização normaliza Unicode em NFC (NFC e NFD geram payload e assinatura equivalentes)', () => {
  const nfc = { manifestId: 'm1', text: 'Segurança'.normalize('NFC') };
  const nfd = { manifestId: 'm1', text: 'Segurança'.normalize('NFD') };
  assert.equal(canonicalizeManifestPayload(nfc), canonicalizeManifestPayload(nfd));
});

// 23. Campo inesperado em schema crítico
await runTest('23. Campo inesperado em schema crítico é rejeitado pela whitelist', () => {
  const ctx = buildContext();
  const badEntry = validateRegistryEntry({ ...ctx.entry, extraAdminOverride: true });
  assert.equal(badEntry.valid, false);
  assert.ok(badEntry.errors.some(e => e.includes('Campo inesperado')));

  const badManifest = validateManifestHeader({ ...ctx.manifest, injectedField: 123 });
  assert.equal(badManifest.valid, false);
  assert.ok(badManifest.errors.some(e => e.includes('Campo inesperado')));
});

// 24. Campos comerciais proibidos aninhados
await runTest('24. Campos comerciais proibidos aninhados são bloqueados recursivamente', () => {
  const ctx = buildContext();
  const nestedCommercial = validateRegistryEntry({
    ...ctx.entry,
    freshnessPolicy: { category: 'manufacturer_manual', maxAgeDays: 365, commissionRate: 15 },
  });
  assert.equal(nestedCommercial.valid, false);
  assert.equal(nestedCommercial.code, 'FORBIDDEN_COMMERCIAL_FIELD');
});

// 25. Preservação de authenticity: false mesmo com tudo aprovado
await runTest('25. Mesmo com HTTPS aprovado, hash íntegro e trecho localizado, authenticity e issuerAuthenticated permanecem false', () => {
  const ctx = buildContext();
  withRollback(ctx.manifest.manifestId, 5, (rb) => {
    const res = evaluateIsolatedTrust({
      manifest: ctx.manifest, document: ctx.document, documentContent: ctx.docText,
      evidences: [ctx.evidence], claims: [ctx.claim], publicKeys: [ctx.keys], rollbackStatePath: rb, referenceDate: REF,
    });
    assert.equal(res.ok, true);
    assert.equal(res.decision.dimensions.authenticity, false);
    assert.equal(res.decision.originStates.issuerAuthenticated, false);
    assert.equal(res.decision.dimensions.humanReviewAuthenticated, false);
  });
});

console.log(`\n📊 Resultado 4B.22.2: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
