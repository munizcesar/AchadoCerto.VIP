#!/usr/bin/env node
/**
 * test-platform-sync.mjs — Testes unitários offline do sync unificado da platform
 * Opera 100% em diretório temporário (os.tmpdir()) com rede mockada,
 * sem tocar src/content real, data/registry real ou backend/.env.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchShopeeProductOffer } from '../adapters/shopee.adapter.js';
import { runSyncProduct } from '../sync-product.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

const FAKE_ENV = {
  SHOPEE_APP_ID: '1234567890',
  SHOPEE_APP_SECRET: 'fake-test-secret-do-not-use',
};

const mockCb = {
  canRequest: () => true,
  recordSuccess: () => {},
  recordFailure: () => {},
};

console.log('🧪 TESTES OFFLINE — Platform Sync & Shopee Adapter Unificado');
console.log('='.repeat(60));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-platform-sync-'));

try {
  await runCase('Adapter rejeita id_mismatch quando itemId/shopId não correspondem', async () => {
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: {
          productOfferV2: {
            pageInfo: { page: 1, limit: 10, hasNextPage: false },
            nodes: [
              {
                itemId: 999999,
                shopId: 888888,
                productName: 'Outro Produto',
                productLink: 'https://shopee.com.br/Outro-i.888888.999999',
                offerLink: 'https://s.shopee.com.br/outro999',
                imageUrl: 'https://down-br.img.susercontent.com/file/outro.webp',
              },
            ],
          },
        },
      }),
    });

    const res = await fetchShopeeProductOffer({
      itemId: '111222',
      shopId: '333444',
      env: FAKE_ENV,
      fetchImpl: mockFetch,
      circuitBreaker: mockCb,
    });

    assert.equal(res.ok, false);
    assert.equal(res.status, 'id_mismatch');
  });

  await runCase('Adapter delega ao shopee-service.js e não contém query GraphQL nem assinatura HMAC próprias', async () => {
    const adapterPath = path.resolve(__dirname, '..', 'adapters', 'shopee.adapter.js');
    const source = fs.readFileSync(adapterPath, 'utf8');

    assert.ok(source.includes("from '../../shopee-service.js'"));
    assert.equal(source.includes("node:crypto"), false);
    assert.equal(source.includes('buildSignedShopeeRequest'), false);
    assert.equal(source.includes('buildProductOfferV2Query'), false);
    assert.equal(source.includes("createHash('sha256')"), false);
  });

  const productDir = path.join(tmpRoot, 'src', 'content', 'products');
  const registryDir = path.join(tmpRoot, 'data', 'registry');
  const backupRoot = path.join(tmpRoot, '.backups', 'ops');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(registryDir, { recursive: true });

  const productFile = path.join(productDir, 'produto-piloto-sync.json');
  const originalProductJson = JSON.stringify({
    id: 'produto-piloto-sync',
    title: 'Produto Piloto Sync',
    links: [
      {
        marketplace: 'shopee',
        rawUrl: 'https://s.shopee.com.br/orig123',
        trackingParams: { itemId: '111222', shopId: '333444' },
      },
    ],
  }, null, 2);
  fs.writeFileSync(productFile, originalProductJson, 'utf8');

  const auditLogPath = path.join(registryDir, 'operations-audit.jsonl');

  await runCase('Sync em dry-run não escreve nem altera o arquivo do produto', async () => {
    const controlPath = path.join(registryDir, 'governance-open.json');
    fs.writeFileSync(controlPath, JSON.stringify({
      schemaVersion: '1.0.0',
      killSwitch: false,
      automationEnabled: false,
      defaultMode: 'dry-run',
      requireExplicitApprovalForApply: true,
      pausedAdapters: [],
    }), 'utf8');

    const res = await runSyncProduct({
      argv: ['--product', 'produto-piloto-sync'],
      repoRoot: tmpRoot,
      controlPath,
      backupRoot,
      auditLogPath,
      auditAuthorizedDir: registryDir,
      env: FAKE_ENV,
      circuitBreaker: mockCb,
      fetchImpl: async () => {
        throw new Error('Não deve chamar rede no dry-run offline');
      },
    });

    assert.equal(res.blocked ?? false, false);
    assert.equal(fs.readFileSync(productFile, 'utf8'), originalProductJson);
  });

  await runCase('Sync com killSwitch true recusa --apply --approve e não escreve nada', async () => {
    const controlLockedPath = path.join(registryDir, 'governance-locked.json');
    fs.writeFileSync(controlLockedPath, JSON.stringify({
      schemaVersion: '1.0.0',
      killSwitch: true,
      automationEnabled: false,
      defaultMode: 'dry-run',
      requireExplicitApprovalForApply: true,
      pausedAdapters: [],
    }), 'utf8');

    const res = await runSyncProduct({
      argv: ['--product', 'produto-piloto-sync', '--apply', '--approve', '--allow-network'],
      repoRoot: tmpRoot,
      controlPath: controlLockedPath,
      backupRoot,
      auditLogPath,
      auditAuthorizedDir: registryDir,
      env: FAKE_ENV,
      circuitBreaker: mockCb,
      fetchImpl: async () => {
        throw new Error('Não deve chamar rede quando killSwitch está ativo');
      },
    });

    assert.equal(res.ok, false);
    assert.equal(res.blocked, true);
    assert.equal(fs.readFileSync(productFile, 'utf8'), originalProductJson);
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
