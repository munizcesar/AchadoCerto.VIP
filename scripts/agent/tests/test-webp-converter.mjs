#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  convertToLightWebp,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_DIMENSION,
} from '../media/webp-converter.js';
import { validateImageBinarySignature } from '../validators/image-validator.js';

function createGradientRgbBuffer(width, height) {
  const buf = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    const g = Math.floor((y * 255) / height);
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      buf[idx] = Math.floor((x * 255) / width);
      buf[idx + 1] = g;
      buf[idx + 2] = 160;
    }
  }
  return buf;
}

async function main() {
  let passed = 0;

  // 1. JPG grande (2400x1600) -> WebP <= 200 KB e <= 1200px
  const largeRgb = createGradientRgbBuffer(2400, 1600);
  const largeJpg = await sharp(largeRgb, { raw: { width: 2400, height: 1600, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();

  const webpFromJpg = await convertToLightWebp(largeJpg);
  assert.ok(Buffer.isBuffer(webpFromJpg), 'Saída deve ser Buffer');
  assert.ok(webpFromJpg.length <= DEFAULT_MAX_BYTES, `WebP de JPG deve ser <= 200 KB (obtido: ${webpFromJpg.length})`);
  assert.equal(webpFromJpg.subarray(0, 4).toString('ascii'), 'RIFF', 'Assinatura RIFF presente');
  assert.equal(webpFromJpg.subarray(8, 12).toString('ascii'), 'WEBP', 'Assinatura WEBP presente');

  const metaJpg = await sharp(webpFromJpg).metadata();
  assert.equal(metaJpg.format, 'webp', 'Formato final é webp');
  assert.ok(metaJpg.width <= DEFAULT_MAX_DIMENSION && metaJpg.height <= DEFAULT_MAX_DIMENSION, 'Lado maior <= 1200px');
  assert.equal(metaJpg.width, 1200, 'Largura redimensionada proporcionalmente para 1200px');
  assert.equal(metaJpg.height, 800, 'Altura redimensionada proporcionalmente para 800px');
  passed++;
  console.log('  ✅ JPG grande convertido para WebP <= 200 KB e 1200x800');

  // 2. PNG (800x600) -> WebP válido sem ampliar
  const pngRgb = createGradientRgbBuffer(800, 600);
  const samplePng = await sharp(pngRgb, { raw: { width: 800, height: 600, channels: 3 } })
    .png()
    .toBuffer();

  const webpFromPng = await convertToLightWebp(samplePng);
  const metaPng = await sharp(webpFromPng).metadata();
  assert.equal(metaPng.format, 'webp', 'PNG convertido para webp');
  assert.equal(metaPng.width, 800, 'PNG menor que 1200px não foi ampliado');
  assert.equal(metaPng.height, 600, 'Altura PNG preservada');
  assert.ok(webpFromPng.length <= DEFAULT_MAX_BYTES, 'WebP de PNG <= 200 KB');
  passed++;
  console.log('  ✅ PNG convertido para WebP válido sem ampliar');

  // 3. WebP já leve (400x300) -> continua válido
  const smallWebpInput = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: 26, g: 86, b: 219 } },
  })
    .webp({ quality: 80 })
    .toBuffer();

  const webpFromWebp = await convertToLightWebp(smallWebpInput);
  const metaWebp = await sharp(webpFromWebp).metadata();
  assert.equal(metaWebp.format, 'webp', 'WebP leve continua webp');
  assert.equal(metaWebp.width, 400, 'Largura original mantida');
  assert.equal(metaWebp.height, 300, 'Altura original mantida');
  assert.ok(webpFromWebp.length <= DEFAULT_MAX_BYTES, 'WebP leve <= 200 KB');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-webp-test-'));
  try {
    const checkFile = path.join(tmpDir, 'check.webp');
    fs.writeFileSync(checkFile, webpFromWebp);
    const sig = validateImageBinarySignature(checkFile, '.webp');
    assert.equal(sig.valid, true, 'validateImageBinarySignature confirma RIFF/WEBP');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  passed++;
  console.log('  ✅ WebP já leve permanece válido com assinatura RIFF/WEBP');

  // 4. Buffer inválido / vazio rejeitado
  await assert.rejects(
    () => convertToLightWebp(Buffer.from('nao-e-imagem')),
    /inválid|suportado/i,
    'Buffer de texto deve ser rejeitado'
  );
  await assert.rejects(
    () => convertToLightWebp(Buffer.alloc(0)),
    /vazio/i,
    'Buffer vazio deve ser rejeitado'
  );
  passed++;
  console.log('  ✅ Buffer inválido e vazio rejeitados');

  // 5. Impossível ficar <= maxBytes rejeitado
  await assert.rejects(
    () => convertToLightWebp(largeJpg, { maxBytes: 10 }),
    /Impossível reduzir/i,
    'Limite impossível deve lançar erro claro'
  );
  passed++;
  console.log('  ✅ Limite impossível rejeitado sem gravar arquivo');

  console.log(`\n📊 test-webp-converter: ${passed}/5 grupos passaram`);
}

main().catch((err) => {
  console.error('❌ Falha em test-webp-converter:', err);
  process.exit(1);
});
