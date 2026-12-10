#!/usr/bin/env node
/**
 * test-governance.mjs — Testes unitários offline do núcleo de governança da platform
 * Opera 100% em diretório temporário (os.tmpdir()), sem tocar data/registry real,
 * src/content real ou backend/.env.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadGovernanceControl, assertExecutionAllowed } from '../control.js';
import { redactSecrets } from '../secrets.js';
import { appendAuditEntry, createOperationId } from '../audit-log.js';
import { createBackup, executeRollback } from '../rollback.js';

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

console.log('🧪 TESTES OFFLINE — Núcleo de Governança (Platform)');
console.log('='.repeat(60));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-gov-test-'));

try {
  await runCase('control.js: fail-closed com arquivo de controle ausente e com killSwitch true', async () => {
    const missingCtrl = loadGovernanceControl({
      repoRoot: tmpRoot,
      controlPath: path.join(tmpRoot, 'nao-existe.json'),
    });
    assert.equal(missingCtrl.valid, false);
    assert.equal(missingCtrl.killSwitch, true);
    assert.equal(
      assertExecutionAllowed({ control: missingCtrl, mode: 'apply', explicitApproval: true }).allowed,
      false
    );

    const lockedPath = path.join(tmpRoot, 'control-locked.json');
    fs.writeFileSync(
      lockedPath,
      JSON.stringify({
        schemaVersion: '1.0.0',
        killSwitch: true,
        automationEnabled: false,
        defaultMode: 'dry-run',
        requireExplicitApprovalForApply: true,
        pausedAdapters: [],
      }),
      'utf8'
    );
    const lockedCtrl = loadGovernanceControl({ repoRoot: tmpRoot, controlPath: lockedPath });
    assert.equal(lockedCtrl.valid, true);
    assert.equal(lockedCtrl.killSwitch, true);

    const applyDecision = assertExecutionAllowed({
      control: lockedCtrl,
      mode: 'apply',
      explicitApproval: true,
    });
    assert.equal(applyDecision.allowed, false);
    assert.equal(applyDecision.canWrite, false);
  });

  await runCase('secrets.js: redactSecrets mascara segredo em string e em objeto', async () => {
    const fakeSecret = 'super-secret-value-xyz';
    const cleanStr = redactSecrets(
      `Authorization: Bearer abc12345 token=${fakeSecret}`,
      { env: {}, extraSecrets: [fakeSecret] }
    );
    assert.equal(cleanStr.includes(fakeSecret), false);
    assert.equal(cleanStr.includes('abc12345'), false);
    assert.ok(cleanStr.includes('[REDACTED]'));

    const cleanObj = redactSecrets(
      { token: 'tok-999', nested: { msg: `vazou ${fakeSecret}` }, safe: 'ok' },
      { env: {}, extraSecrets: [fakeSecret] }
    );
    assert.equal(cleanObj.token, '[REDACTED]');
    assert.equal(cleanObj.nested.msg.includes(fakeSecret), false);
    assert.equal(cleanObj.safe, 'ok');
  });

  await runCase('audit-log.js: grava JSONL sanitizado em tmpdir', async () => {
    const auditDir = path.join(tmpRoot, 'data', 'registry');
    fs.mkdirSync(auditDir, { recursive: true });
    const logPath = path.join(auditDir, 'operations-audit.jsonl');
    const fakeSecret = 'secret-audit-987654';

    const entry = appendAuditEntry(
      {
        operationId: createOperationId('test'),
        actor: 'unit-test',
        mode: 'dry-run',
        action: 'SYNC',
        result: 'ok',
        details: { note: `cred=${fakeSecret}`, token: 'secret-tok' },
      },
      {
        repoRoot: tmpRoot,
        env: {},
        extraSecrets: [fakeSecret],
      }
    );

    assert.ok(entry.operationId);
    const raw = fs.readFileSync(logPath, 'utf8');
    assert.equal(raw.includes(fakeSecret), false);
    assert.equal(raw.includes('secret-tok'), false);
    assert.ok(raw.includes('[REDACTED]'));
  });

  await runCase('rollback.js: faz backup SHA-256 e restaura em diretório temporário', async () => {
    const rbRoot = fs.mkdtempSync(path.join(tmpRoot, 'rb-'));
    const productRel = 'src/content/products/teste-piloto.json';
    const productAbs = path.join(rbRoot, productRel);
    fs.mkdirSync(path.dirname(productAbs), { recursive: true });

    const originalContent = JSON.stringify({ id: 'teste-piloto', title: 'Original' }, null, 2);
    const mutatedContent = JSON.stringify({ id: 'teste-piloto', title: 'Mutado' }, null, 2);
    fs.writeFileSync(productAbs, originalContent, 'utf8');

    const opId = createOperationId('backup');
    const backupRoot = path.join(rbRoot, '.backups', 'ops');
    const auditDir = path.join(rbRoot, 'data', 'registry');
    fs.mkdirSync(auditDir, { recursive: true });
    const auditLogPath = path.join(auditDir, 'operations-audit.jsonl');

    createBackup({
      repoRoot: rbRoot,
      backupRoot,
      operationId: opId,
      targetFiles: [productRel],
    });

    fs.writeFileSync(productAbs, mutatedContent, 'utf8');
    assert.equal(fs.readFileSync(productAbs, 'utf8'), mutatedContent);

    const controlOpen = {
      valid: true,
      killSwitch: false,
      automationEnabled: false,
      defaultMode: 'dry-run',
      requireExplicitApprovalForApply: true,
      pausedAdapters: [],
    };

    const rbRes = executeRollback({
      repoRoot: rbRoot,
      backupRoot,
      operationId: opId,
      control: controlOpen,
      mode: 'apply',
      explicitApproval: true,
      auditAuthorizedDir: auditDir,
      auditLogPath,
      env: {},
    });

    assert.equal(rbRes.restored, true);
    assert.equal(fs.readFileSync(productAbs, 'utf8'), originalContent);
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
