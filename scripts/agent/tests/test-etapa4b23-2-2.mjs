#!/usr/bin/env node
/**
 * test-etapa4b23-2-2.mjs — Endurecimento Final do Adaptador de Confiança
 * AchadoCerto.VIP — Etapa 4B.23.2.2
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b23-2-2.mjs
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
} from '../trust/trust-adapter.js';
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

console.log('\n🧪 ETAPA 4B.23.2.2 — ENDURECIMENTO FINAL DO ADAPTADOR DE CONFIANÇA\n');

await runTest('1. Variações de maiúsculas e minúsculas nos campos proibidos são bloqueadas', () => {
  const payload = {
    PublicKeys: ['k1'],
    sources: [{ MANIFEST: {}, nested: { RecoveryReference: {} } }],
  };
  const findings = detectPayloadTrustInjection(payload);
  assert.ok(findings.some(f => f.includes('PublicKeys')));
  assert.ok(findings.some(f => f.includes('MANIFEST')));
  assert.ok(findings.some(f => f.includes('RecoveryReference')));

  const res = evaluateOpportunityTrust(payload, { trustEvaluationEnabled: true });
  assert.equal(res.code, 'PAYLOAD_TRUST_INJECTION_BLOCKED');
});

await runTest('2. Proxy no nível superior é bloqueado sem executar nenhum trap', () => {
  let trapCalled = false;
  const topProxy = new Proxy({ a: 1 }, {
    ownKeys() { trapCalled = true; return ['a']; },
    getOwnPropertyDescriptor() { trapCalled = true; return { enumerable: true, configurable: true, value: 1 }; },
    getPrototypeOf() { trapCalled = true; return Object.prototype; },
    get() { trapCalled = true; return 1; },
  });
  const findings = detectPayloadTrustInjection(topProxy);
  assert.equal(trapCalled, false);
  assert.ok(findings.includes('payload[proxy_blocked]'));

  const res = evaluateOpportunityTrust(topProxy, { trustEvaluationEnabled: true });
  assert.equal(trapCalled, false);
  assert.equal(res.code, 'PAYLOAD_TRUST_INJECTION_BLOCKED');
});

await runTest('3. Proxy dentro de arrays é bloqueado sem executar traps', () => {
  let trapCalled = false;
  const arrProxy = new Proxy({ id: 'src' }, {
    ownKeys() { trapCalled = true; return ['id']; },
    getOwnPropertyDescriptor() { trapCalled = true; return { enumerable: true, configurable: true, value: 'src' }; },
  });
  const res = evaluateOpportunityTrust({ id: 'opp', sources: [arrProxy] }, { trustEvaluationEnabled: true });
  assert.equal(trapCalled, false);
  assert.equal(res.code, 'PAYLOAD_TRUST_INJECTION_BLOCKED');
});

await runTest('4. Proxy em objetos aninhados é bloqueado sem executar traps', () => {
  let trapCalled = false;
  const deepProxy = new Proxy({}, {
    ownKeys() { trapCalled = true; return []; },
    get() { trapCalled = true; return null; },
  });
  const res = evaluateOpportunityTrust({ id: 'opp', meta: { inner: { target: deepProxy } } }, { trustEvaluationEnabled: true });
  assert.equal(trapCalled, false);
  assert.equal(res.code, 'PAYLOAD_TRUST_INJECTION_BLOCKED');
});

await runTest('5. Arquivo substituído entre lstatSync e openSync/fstatSync é bloqueado (TOCTOU_ARQUIVO_ALTERADO)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'toctou-4b2322-'));
  const keysPath = path.join(tmpDir, 'keys.json');
  const manifestPath = path.join(tmpDir, 'manifest.json');
  const rbPath = path.join(tmpDir, 'rb.json');
  let closed = false;
  try {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
      fileSystem: {
        existsSync: () => true,
        lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => true, ino: 100, dev: 1, size: 50 }),
        openSync: () => 42,
        fstatSync: () => ({ isFile: () => true, ino: 999, dev: 1, size: 50 }), // inode trocado entre lstat e open!
        readFileSync: () => Buffer.from('{}'),
        closeSync: (fd) => { if (fd === 42) closed = true; },
      },
    });
    const res = adapter.evaluateOpportunityTrust({ id: 'opp', sources: [] }, { trustEvaluationEnabled: true });
    assert.equal(res.code, 'TOCTOU_ARQUIVO_ALTERADO');
    assert.equal(closed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('6. Arquivo não regular (ex: FIFO/diretório no descritor aberto) é rejeitado e descritor fechado', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nonreg-4b2322-'));
  const keysPath = path.join(tmpDir, 'keys.json');
  let closed = false;
  try {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath: path.join(tmpDir, 'manifest.json'),
      rollbackStatePath: path.join(tmpDir, 'rb.json'),
      fileSystem: {
        existsSync: () => true,
        lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => true, ino: 10, dev: 1, size: 10 }),
        openSync: () => 77,
        fstatSync: () => ({ isFile: () => false, ino: 10, dev: 1, size: 10 }),
        closeSync: (fd) => { if (fd === 77) closed = true; },
      },
    });
    const res = adapter.evaluateOpportunityTrust({ id: 'opp', sources: [] }, { trustEvaluationEnabled: true });
    assert.equal(res.code, 'PUBLIC_KEYS_INVALID');
    assert.equal(closed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('7. Erro de abertura/leitura fecha descritor em caso de exceção e retorna estado não verificado', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ioerr-4b2322-'));
  const keysPath = path.join(tmpDir, 'keys.json');
  let closed = false;
  try {
    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath: path.join(tmpDir, 'manifest.json'),
      rollbackStatePath: path.join(tmpDir, 'rb.json'),
      fileSystem: {
        existsSync: () => true,
        lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => true, ino: 10, dev: 1, size: 10 }),
        openSync: () => 88,
        fstatSync: () => ({ isFile: () => true, ino: 10, dev: 1, size: 10 }),
        readFileSync: () => { throw new Error('EIO read error'); },
        closeSync: (fd) => { if (fd === 88) closed = true; },
      },
    });
    const res = adapter.evaluateOpportunityTrust({ id: 'opp', sources: [] }, { trustEvaluationEnabled: true });
    assert.equal(res.overallStatus, 'UNVERIFIED');
    assert.equal(res.code, 'PUBLIC_KEYS_INVALID');
    assert.equal(closed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runTest('8. Compatibilidade real no ambiente Windows/local: leitura por descritor com sucesso e fechamento', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'winfs-4b2322-'));
  const keysPath = path.join(tmpDir, 'keys.json');
  const manifestPath = path.join(tmpDir, 'manifest.json');
  const rbPath = path.join(tmpDir, 'rb.json');
  try {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const manifest = signManifestWithPrivateKey({
      manifestId: 'm-win',
      manifestVersion: 1,
      minAcceptedManifestVersion: 1,
      keyId: 'k1',
      keyVersion: 1,
      revokedKeyIds: [],
      signedAt: '2026-12-03T00:00:00Z',
      entries: [],
    }, privPem);
    initializeRollbackState(rbPath, { manifestId: 'm-win', minAcceptedManifestVersion: 1 });
    fs.writeFileSync(keysPath, JSON.stringify({ publicKeys: [{ keyId: 'k1', keyVersion: 1, publicKeyPem: pubPem }] }));
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));

    const adapter = createTrustAdapterForTest({
      authorizedRoot: tmpDir,
      publicKeysPath: keysPath,
      manifestPath,
      rollbackStatePath: rbPath,
    });
    const res = adapter.evaluateOpportunityTrust({ id: 'opp', sources: [] }, { trustEvaluationEnabled: true });
    assert.equal(res.overallStatus, 'UNVERIFIED');
    assert.equal(res.manifestVersion, 1);
    assert.equal(res.authenticity, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`\n📊 Resultado 4B.23.2.2: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
