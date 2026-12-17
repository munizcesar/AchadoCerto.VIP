#!/usr/bin/env node
/**
 * test-connectors-shopee.mjs — Testes offline dos conectores e download de imagem Shopee
 * Sem rede real, sem credenciais reais e usando apenas diretório temporário em os.tmpdir().
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  downloadShopeeProductImage,
  shopeeConnector,
} from '../connectors/shopee-connector.js';
import { validateImageBinarySignature } from '../validators/image-validator.js';
import {
  createConnectorRegistry,
  discoverAcrossConnectors,
  defaultConnectorRegistry,
} from '../connectors/connector-registry.js';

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

console.log('🧪 TESTES OFFLINE — Conectores & Download de Imagem Shopee');
console.log('='.repeat(60));

await runCase('Download aceito de host permitido com PNG convertido para WebP leve', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-pr13-ok-'));
  try {
    const validPngBytes = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 26, g: 86, b: 219 } },
    })
      .png()
      .toBuffer();
    const mockFetch = async (url, init) => {
      assert.equal(init?.redirect, 'error');
      assert.ok(url.startsWith('https://down-br.img.susercontent.com/'));
      return {
        ok: true,
        status: 200,
        headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => validPngBytes,
      };
    };

    const res = await downloadShopeeProductImage(
      { imageUrl: 'https://down-br.img.susercontent.com/file/produto-ok.png', slug: 'produto-shopee-teste' },
      { rootDir: tmpRoot, fetchImpl: mockFetch }
    );

    assert.equal(res.ok, true);
    assert.equal(res.frontmatterPath, '/images/posts/produto-shopee-teste.webp');
    assert.equal(fs.existsSync(res.localPath), true);
    assert.ok(fs.statSync(res.localPath).size <= 200 * 1024);
    assert.equal(validateImageBinarySignature(res.localPath, '.webp').valid, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Download aceito com JPG grande redimensionado e convertido para WebP leve', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-pr13-jpg-'));
  try {
    const validJpgBytes = await sharp({
      create: { width: 1600, height: 1200, channels: 3, background: { r: 17, g: 24, b: 39 } },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'image/jpeg' },
      arrayBuffer: async () => validJpgBytes,
    });

    const res = await downloadShopeeProductImage(
      { imageUrl: 'https://down-br.img.susercontent.com/file/produto-grande.jpg', slug: 'produto-shopee-jpg' },
      { rootDir: tmpRoot, fetchImpl: mockFetch }
    );

    assert.equal(res.ok, true);
    assert.equal(res.frontmatterPath, '/images/posts/produto-shopee-jpg.webp');
    assert.equal(fs.existsSync(res.localPath), true);
    assert.ok(fs.statSync(res.localPath).size <= 200 * 1024);
    const meta = await sharp(fs.readFileSync(res.localPath)).metadata();
    assert.equal(meta.format, 'webp');
    assert.ok(meta.width <= 1200 && meta.height <= 1200);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Rejeição de host fora da allowlist da Shopee sem chamar rede', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-pr13-host-'));
  try {
    let fetchCalled = false;
    const mockFetch = async () => {
      fetchCalled = true;
      throw new Error('Não deveria chamar fetch para host proibido');
    };

    const res = await downloadShopeeProductImage(
      { imageUrl: 'https://evil.example.com/fake.png', slug: 'produto-host-invalido' },
      { rootDir: tmpRoot, fetchImpl: mockFetch }
    );

    assert.equal(res.ok, false);
    assert.equal(res.localPath, null);
    assert.equal(res.frontmatterPath, null);
    assert.equal(fetchCalled, false);
    assert.equal(fs.existsSync(path.join(tmpRoot, 'public', 'images', 'posts')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Rejeição de imagem com assinatura binária inválida sem gravar destino', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-pr13-sig-'));
  try {
    const fakeBytes = Buffer.from('<html>not-an-image</html>');
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => fakeBytes,
    });

    const res = await downloadShopeeProductImage(
      { imageUrl: 'https://cf.shopee.com.br/file/corrompida.png', slug: 'produto-assinatura-ruim' },
      { rootDir: tmpRoot, fetchImpl: mockFetch }
    );

    assert.equal(res.ok, false);
    assert.equal(res.localPath, null);
    assert.equal(res.frontmatterPath, null);
    assert.equal(
      fs.existsSync(path.join(tmpRoot, 'public', 'images', 'posts', 'produto-assinatura-ruim.png')),
      false
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Registro do conector Shopee no registry com isolamento de falha', async () => {
  assert.ok(defaultConnectorRegistry.get('shopee'));

  const brokenConnector = {
    marketplace: 'broken_mock',
    searchByKeyword: async () => { throw new Error('Falha simulada no conector'); },
    validateLinks: () => ({ valid: false }),
    normalizeItem: () => ({}),
  };

  const registry = createConnectorRegistry([brokenConnector, shopeeConnector]);
  const mockTransport = async () => ({
    status: 200,
    body: JSON.stringify({
      data: {
        productOfferV2: {
          pageInfo: { page: 1, limit: 5, hasNextPage: false },
          nodes: [
            {
              itemId: 555111,
              shopId: 222,
              productName: 'Umidificador Teste',
              productLink: 'https://shopee.com.br/Umidificador-i.222.555111',
              offerLink: 'https://s.shopee.com.br/umi555',
              imageUrl: 'https://img.susercontent.com/file/umi.webp',
            },
          ],
        },
      },
    }),
  });

  const discovery = await discoverAcrossConnectors({
    keywords: ['umidificador'],
    connectors: registry.list(),
    perConnectorOptions: {
      shopee: {
        env: { SHOPEE_APP_ID: '123456', SHOPEE_APP_SECRET: 'fake-secret' },
        transport: mockTransport,
        timestamp: 1700000000,
        queriedAt: '2026-12-08T00:00:00.000Z',
      },
    },
  });

  assert.equal(discovery.connectorErrors.length, 1);
  assert.equal(discovery.connectorErrors[0].marketplace, 'broken_mock');
  assert.equal(discovery.candidates.length, 1);
  assert.equal(discovery.candidates[0].marketplace, 'shopee');
  assert.equal(discovery.candidates[0].externalIds.primaryId, '555111');
});

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
