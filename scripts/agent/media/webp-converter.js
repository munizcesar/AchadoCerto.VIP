import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { validateImageBinarySignature } from '../validators/image-validator.js';

export const DEFAULT_MAX_DIMENSION = 1200;
export const DEFAULT_MAX_BYTES = 200 * 1024;
export const DEFAULT_QUALITIES = [82, 75, 68];

const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);

function assertValidWebpSignature(webpBuffer) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-webp-sig-'));
  const tmpFile = path.join(tmpDir, 'out.webp');
  try {
    fs.writeFileSync(tmpFile, webpBuffer);
    const sig = validateImageBinarySignature(tmpFile, '.webp');
    if (!sig.valid) {
      throw new Error(sig.reason || 'Assinatura RIFF/WEBP inválida na imagem convertida');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Converte um Buffer de imagem (JPG, PNG ou WebP) para WebP leve em memória:
 * redimensiona proporcionalmente para lado maior até maxDimension (sem ampliar)
 * e tenta qualidades progressivas até atingir <= maxBytes.
 * Não escreve arquivo final em disco e não conhece marketplace.
 *
 * @param {Buffer} inputBuffer
 * @param {{ maxDimension?: number, maxBytes?: number, qualities?: number[] }} [options]
 * @returns {Promise<Buffer>}
 */
export async function convertToLightWebp(inputBuffer, options = {}) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('Buffer de imagem inválido ou vazio');
  }

  const maxDimension = Number.isInteger(options.maxDimension) && options.maxDimension > 0
    ? options.maxDimension
    : DEFAULT_MAX_DIMENSION;
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : DEFAULT_MAX_BYTES;
  const qualities = Array.isArray(options.qualities) && options.qualities.length > 0
    ? options.qualities
    : DEFAULT_QUALITIES;

  let metadata;
  try {
    metadata = await sharp(inputBuffer).metadata();
  } catch (err) {
    throw new Error(`Imagem inválida para conversão WebP: ${err.message}`);
  }

  if (!metadata?.format || !ALLOWED_FORMATS.has(metadata.format)) {
    throw new Error(`Formato de imagem não suportado: ${metadata?.format || 'desconhecido'}`);
  }
  if (!metadata.width || !metadata.height) {
    throw new Error('Dimensões da imagem inválidas ou ausentes');
  }

  let lastSize = 0;
  for (const quality of qualities) {
    const candidate = await sharp(inputBuffer)
      .resize({
        width: maxDimension,
        height: maxDimension,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality })
      .toBuffer();

    lastSize = candidate.length;
    if (candidate.length <= maxBytes) {
      assertValidWebpSignature(candidate);
      return candidate;
    }
  }

  throw new Error(
    `Impossível reduzir imagem WebP para <= ${maxBytes} bytes (menor obtido: ${lastSize} bytes)`
  );
}
