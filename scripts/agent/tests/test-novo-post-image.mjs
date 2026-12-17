#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

import { downloadImage } from '../../novo-post.js';
import {
  LIGHT_WEBP_MAX_BYTES,
  validateImageBinarySignature,
  validateImageBufferSignature,
  validateImages,
} from '../validators/image-validator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..', '..');

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}: ${err.message}`);
    failed++;
  }
}

function startMockImageServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

console.log('🧪 TESTES OFFLINE — novo-post.js & image-validator.js');
console.log('='.repeat(60));

const jpgLargeBuf = await sharp({
  create: { width: 1600, height: 1000, channels: 3, background: { r: 26, g: 86, b: 219 } },
})
  .jpeg({ quality: 90 })
  .toBuffer();

const pngBuf = await sharp({
  create: { width: 640, height: 480, channels: 4, background: { r: 250, g: 249, b: 246, alpha: 1 } },
})
  .png()
  .toBuffer();

const mockServer = await startMockImageServer((req, res) => {
  if (req.url === '/produto.jpg') {
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpgLargeBuf.length });
    res.end(jpgLargeBuf);
    return;
  }
  if (req.url === '/produto.png') {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': pngBuf.length });
    res.end(pngBuf);
    return;
  }
  if (req.url === '/invalida.html') {
    const fake = Buffer.from('<html>'.repeat(200));
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': fake.length });
    res.end(fake);
    return;
  }
  if (req.url === '/tiny.bin') {
    const tiny = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': tiny.length });
    res.end(tiny);
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

try {
  await runCase('JPG grande baixado via downloadImage vira WebP real válido e leve (<= 1200px, <= 200 KB)', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-novopost-jpg-'));
    try {
      const destPath = path.join(tmpRoot, 'public', 'images', 'posts', 'produto-jpg-teste.webp');
      await downloadImage(`${mockServer.baseUrl}/produto.jpg`, destPath);

      assert.equal(fs.existsSync(destPath), true);
      const written = fs.readFileSync(destPath);
      assert.ok(written.length <= LIGHT_WEBP_MAX_BYTES, `WebP excedeu 200 KB: ${written.length}`);
      assert.equal(validateImageBinarySignature(destPath, '.webp').valid, true);
      assert.equal(validateImageBufferSignature(written, '.jpg').valid, false);
      assert.equal(validateImageBufferSignature(written, '.png').valid, false);

      const meta = await sharp(written).metadata();
      assert.equal(meta.format, 'webp');
      assert.ok(meta.width <= 1200 && meta.height <= 1200);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  await runCase('PNG baixado via downloadImage vira WebP real válido e leve sem ampliar', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-novopost-png-'));
    try {
      const destPath = path.join(tmpRoot, 'public', 'images', 'posts', 'produto-png-teste.webp');
      await downloadImage(`${mockServer.baseUrl}/produto.png`, destPath);

      assert.equal(fs.existsSync(destPath), true);
      const written = fs.readFileSync(destPath);
      assert.ok(written.length <= LIGHT_WEBP_MAX_BYTES);
      assert.equal(validateImageBinarySignature(destPath, '.webp').valid, true);

      const meta = await sharp(written).metadata();
      assert.equal(meta.format, 'webp');
      assert.equal(meta.width, 640);
      assert.equal(meta.height, 480);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  await runCase('Bytes inválidos ou tracking pixel são rejeitados sem gravar arquivo', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-novopost-bad-'));
    try {
      const badHtmlDest = path.join(tmpRoot, 'public', 'images', 'posts', 'invalida.webp');
      await assert.rejects(
        () => downloadImage(`${mockServer.baseUrl}/invalida.html`, badHtmlDest),
        /validação binária|WebP, PNG ou JPEG/i
      );
      assert.equal(fs.existsSync(badHtmlDest), false);

      const tinyDest = path.join(tmpRoot, 'public', 'images', 'posts', 'tiny.webp');
      await assert.rejects(
        () => downloadImage(`${mockServer.baseUrl}/tiny.bin`, tinyDest),
        /tracking pixel|inválida/i
      );
      assert.equal(fs.existsSync(tinyDest), false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  await runCase('Nenhum arquivo .webp gerado contém assinatura JPG/PNG e disfarce é rejeitado', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-novopost-sig-'));
    try {
      const disguisedWebp = path.join(tmpRoot, 'disfarce.webp');
      fs.writeFileSync(disguisedWebp, jpgLargeBuf);
      assert.equal(validateImageBinarySignature(disguisedWebp, '.webp').valid, false);
      assert.equal(validateImageBufferSignature(jpgLargeBuf, '.webp').valid, false);

      const outWebp = path.join(tmpRoot, 'real.webp');
      await downloadImage(`${mockServer.baseUrl}/produto.jpg`, outWebp);
      const outBytes = fs.readFileSync(outWebp);
      assert.equal(validateImageBufferSignature(outBytes, '.jpg').valid, false);
      assert.equal(validateImageBufferSignature(outBytes, '.png').valid, false);
      assert.equal(validateImageBufferSignature(outBytes, '.webp').valid, true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  await runCase('image-validator aplica WebP <= 200 KB em produção nova sem quebrar legado', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-imgval-mode-'));
    try {
      const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
      fs.mkdirSync(imgDir, { recursive: true });

      // 1. WebP leve válido (>= 1 KB e <= 200 KB) -> passa em enforceLightWebp: true
      const lightWebp = await sharp({
        create: {
          width: 400,
          height: 400,
          channels: 3,
          noise: { type: 'gaussian', mean: 128, sigma: 30 },
        },
      }).webp({ quality: 80 }).toBuffer();
      assert.ok(lightWebp.length >= 1024 && lightWebp.length <= LIGHT_WEBP_MAX_BYTES);
      fs.writeFileSync(path.join(imgDir, 'produto-novo.webp'), lightWebp);

      const mdOk = `---\nimage: /images/posts/produto-novo.webp\n---\nTexto`;
      const resOk = validateImages({
        markdown: mdOk,
        productName: 'Produto Novo',
        slug: 'produto-novo',
        imageFile: 'produto-novo.webp',
        rootDir: tmpRoot,
        enforceLightWebp: true,
      });
      assert.equal(resOk.passed, true);

      // 2. JPG válido -> passa no modo legado (default), mas falha em enforceLightWebp: true
      fs.writeFileSync(path.join(imgDir, 'produto-legado.jpg'), jpgLargeBuf);
      const mdJpg = `---\nimage: /images/posts/produto-legado.jpg\n---\nTexto`;
      const resLegacy = validateImages({
        markdown: mdJpg,
        productName: 'Produto Legado',
        slug: 'produto-legado',
        imageFile: 'produto-legado.jpg',
        rootDir: tmpRoot,
      });
      assert.equal(resLegacy.passed, true);

      const resStrictJpg = validateImages({
        markdown: mdJpg,
        productName: 'Produto Legado',
        slug: 'produto-legado',
        imageFile: 'produto-legado.jpg',
        rootDir: tmpRoot,
        enforceLightWebp: true,
      });
      assert.equal(resStrictJpg.passed, false);

      // 3. WebP > 200 KB -> falha em enforceLightWebp: true
      const heavyBuf = Buffer.concat([lightWebp, Buffer.alloc(LIGHT_WEBP_MAX_BYTES + 1024, 0)]);
      fs.writeFileSync(path.join(imgDir, 'produto-pesado.webp'), heavyBuf);
      const mdHeavy = `---\nimage: /images/posts/produto-pesado.webp\n---\nTexto`;
      const resHeavy = validateImages({
        markdown: mdHeavy,
        productName: 'Produto Pesado',
        slug: 'produto-pesado',
        imageFile: 'produto-pesado.webp',
        rootDir: tmpRoot,
        enforceLightWebp: true,
      });
      assert.equal(resHeavy.passed, false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
} finally {
  await mockServer.close();
}

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) {
  process.exit(1);
}
