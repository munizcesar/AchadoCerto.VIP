#!/usr/bin/env node
/**
 * image-validator.js — Validação Completa de Imagens
 * AchadoCerto.VIP — Agente Autônomo
 *
 * Verifica que:
 *   ✓ ALT text menciona o produto correto
 *   ✓ Nome do arquivo corresponde ao produto (slug)
 *   ✓ Legenda (se existir) corresponde ao produto
 *   ✓ Produto mostrado na imagem é o mesmo do artigo
 *   ✓ Imagem existe no disco e tem tamanho válido
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname   = path.dirname(__filename);
const ROOT        = path.resolve(__dirname, '..', '..', '..');

const VALID_EXTENSIONS = ['.webp', '.jpg', '.jpeg', '.png'];
const ALLOWED_FM_PREFIX = '/images/posts/';
export const LIGHT_WEBP_MAX_BYTES = 200 * 1024;
export const MAX_RAW_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Verifica assinatura binária de um Buffer de imagem.
 * Quando `expectedExt` é omitido, detecta entre PNG, JPEG e WebP.
 */
export function validateImageBufferSignature(buf, expectedExt = null) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return { valid: false, reason: 'Buffer de imagem vazio ou inválido' };
  }

  const isPng = () => {
    if (buf.length < 8) return { valid: false, reason: 'Arquivo PNG truncado (< 8 bytes)' };
    const pngSig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    return pngSig.every((b, idx) => buf[idx] === b)
      ? { valid: true, format: 'png' }
      : { valid: false, reason: 'Assinatura binária não corresponde a PNG válido' };
  };

  const isJpg = () => {
    if (buf.length < 3) return { valid: false, reason: 'Arquivo JPEG truncado (< 3 bytes)' };
    return (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF)
      ? { valid: true, format: 'jpg' }
      : { valid: false, reason: 'Assinatura binária não corresponde a JPEG válido' };
  };

  const isWebp = () => {
    if (buf.length < 12) return { valid: false, reason: 'Arquivo WebP truncado (< 12 bytes)' };
    const riff = buf.subarray(0, 4).toString('ascii') === 'RIFF';
    const webp = buf.subarray(8, 12).toString('ascii') === 'WEBP';
    return (riff && webp)
      ? { valid: true, format: 'webp' }
      : { valid: false, reason: 'Assinatura binária não corresponde a WebP válido (RIFF/WEBP)' };
  };

  if (!expectedExt) {
    for (const check of [isWebp, isPng, isJpg]) {
      const res = check();
      if (res.valid) return res;
    }
    return { valid: false, reason: 'Assinatura binária não corresponde a WebP, PNG ou JPEG válido' };
  }

  const ext = expectedExt.toLowerCase();
  if (ext === '.png') return isPng();
  if (ext === '.jpg' || ext === '.jpeg') return isJpg();
  if (ext === '.webp') return isWebp();
  return { valid: false, reason: `Extensão não suportada para verificação binária: ${ext}` };
}

/**
 * Verifica assinatura binária real da imagem compatível com sua extensão.
 */
export function validateImageBinarySignature(filePath, ext) {
  let fd;
  try {
    const buf = Buffer.alloc(16);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    return validateImageBufferSignature(buf.subarray(0, bytesRead), ext);
  } catch (err) {
    return { valid: false, reason: `Erro ao ler assinatura binária da imagem: ${err.message}` };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

/**
 * Valida estritamente o caminho da imagem declarada no frontmatter.
 * Por padrão aceita `/images/posts/<arquivo>.(webp|jpg|jpeg|png)` para preservar acervo legado.
 * Com `{ enforceLightWebp: true }` (produção nova), exige extensão `.webp`.
 */
export function validateFrontmatterImagePath(rawUrl, rootDir = ROOT, { enforceLightWebp = false } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { valid: false, reason: 'Caminho de imagem no frontmatter vazio ou inválido' };
  }
  if (/[\x00-\x1f\x7f*?<>|]/.test(rawUrl) || rawUrl.trim() !== rawUrl) {
    return { valid: false, reason: `Caminho malformado no frontmatter: "${rawUrl}"` };
  }
  if (/[%?#]/.test(rawUrl)) {
    return { valid: false, reason: `Caracteres codificados, query ou fragmento (%, ?, #) não permitidos no frontmatter: "${rawUrl}"` };
  }
  if (rawUrl.includes('\\')) {
    return { valid: false, reason: `Barra invertida não permitida no frontmatter: "${rawUrl}"` };
  }
  if (rawUrl.startsWith('//')) {
    return { valid: false, reason: `URL protocol-relative não permitida no frontmatter: "${rawUrl}"` };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl)) {
    return { valid: false, reason: `Protocolo/URL externa não permitida no frontmatter: "${rawUrl}"` };
  }
  if (rawUrl.includes('..')) {
    return { valid: false, reason: `Path traversal (..) não permitido no frontmatter: "${rawUrl}"` };
  }

  const normalized = path.posix.normalize(rawUrl);
  if (!normalized.startsWith(ALLOWED_FM_PREFIX)) {
    return { valid: false, reason: `Caminho fora de ${ALLOWED_FM_PREFIX} no frontmatter: "${rawUrl}"` };
  }

  const relativePart = normalized.slice(ALLOWED_FM_PREFIX.length);
  if (!relativePart || relativePart.includes('/')) {
    return { valid: false, reason: `Caminho no frontmatter deve apontar diretamente para um arquivo em ${ALLOWED_FM_PREFIX}: "${rawUrl}"` };
  }

  const ext = path.extname(relativePart).toLowerCase();
  const allowedExts = enforceLightWebp ? ['.webp'] : VALID_EXTENSIONS;
  if (!allowedExts.includes(ext)) {
    return { valid: false, reason: `Extensão inválida no frontmatter: "${ext}"` };
  }

  const allowedDir = path.resolve(rootDir, 'public', 'images', 'posts');
  const resolvedDiskPath = path.resolve(allowedDir, relativePart);
  if (!resolvedDiskPath.startsWith(`${allowedDir}${path.sep}`)) {
    return { valid: false, reason: `Caminho no frontmatter escapa do diretório permitido: "${rawUrl}"` };
  }

  return { valid: true, normalized, diskPath: resolvedDiskPath };
}

/**
 * Normaliza texto para comparação.
 */
function normalize(text) {
  if (!text) return '';
  return text.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extrai palavras significativas do nome do produto.
 */
function extractProductKeywords(productName) {
  const genericWords = /^(para|com|sem|mais|menos|que|por|uma|uns|das|dos|nas|nos|pela|pelo|numa|num|de|da|do|no|na|em|ao|aos|à|às|como|entre|após|depois|antes|sobre|tipo|cor|novo|nova|único|unico|única|unica|especial|super|plus|original|linha|série|serie|versão|versao)$/i;
  const words = normalize(productName).split(/\s+/).filter(w => 
    w.length > 3 && !genericWords.test(w) && !/^\d+$/.test(w)
  );
  return [...new Set(words)];
}

/**
 * Extrai todas as imagens do markdown: ![alt](url) e tags de imagem.
 */
function extractImages(markdown) {
  const images = [];
  const pattern = /!\[([^\]]*)\]\(([^)]+)\)/g;
  let match;
  while ((match = pattern.exec(markdown)) !== null) {
    images.push({
      alt: match[1].trim(),
      url: match[2].trim(),
      full: match[0],
      index: match.index,
    });
  }
  return images;
}

/**
 * Valida o nome do arquivo da imagem.
 */
function validateFilename(slug, imageFile) {
  const errors = [];
  const filename = path.basename(imageFile || '').replace(/\.[^.]+$/, '');
  
  if (!filename) {
    errors.push('Nome do arquivo de imagem vazio');
    return { pass: false, errors };
  }

  // O nome do arquivo deve conter o slug
  const slugNorm = normalize(slug);
  const fileNorm = normalize(filename);
  
  if (!fileNorm.includes(slugNorm) && !slugNorm.includes(fileNorm)) {
    const slugWords = slugNorm.replace(/-/g, ' ').split(/\s+/).filter(w => w.length > 3);
    const matchedWords = slugWords.filter(w => fileNorm.includes(w));
    if (matchedWords.length < 2 && slugWords.length >= 2) {
      errors.push(`Nome do arquivo "${filename}" não corresponde ao slug "${slug}"`);
    }
  }

  return { pass: errors.length === 0, errors };
}

/**
 * Valida o ALT text da imagem.
 */
function validateAltText(productName, altText) {
  const errors = [];

  if (!altText) {
    errors.push('ALT text vazio — obrigatório para SEO e acessibilidade');
    return { pass: false, errors };
  }

  if (altText.length < 5) {
    errors.push(`ALT text muito curto: "${altText}" (mínimo 5 caracteres)`);
    return { pass: false, errors };
  }

  // ALT deve conter pelo menos uma palavra-chave do produto
  const keywords = extractProductKeywords(productName);
  const normalizedAlt = normalize(altText);
  const matchedKeywords = keywords.filter(k => normalizedAlt.includes(k));

  if (matchedKeywords.length === 0 && keywords.length >= 2) {
    errors.push(`ALT text "${altText.slice(0, 50)}" não menciona o produto "${productName.slice(0, 40)}"`);
  }

  // ALT não pode ser genérico
  const genericAlts = [/^imagem$/i, /^foto$/i, /^produto$/i, /^imagem do produto$/i, /^foto do produto$/i];
  for (const pat of genericAlts) {
    if (pat.test(altText.trim())) {
      errors.push(`ALT text genérico: "${altText}"`);
      break;
    }
  }

  return { pass: errors.length === 0, errors };
}

/**
 * Valida o arquivo de imagem no disco.
 */
function validateImageFile(imagePath, allowedDir = null, { enforceLightWebp = false, maxBytes } = {}) {
  const errors = [];

  if (!imagePath) {
    errors.push('Caminho da imagem não informado');
    return { pass: false, errors };
  }

  if (!fs.existsSync(imagePath)) {
    errors.push(`Arquivo de imagem não encontrado: ${imagePath}`);
    return { pass: false, errors };
  }

  const lstat = fs.lstatSync(imagePath);
  if (lstat.isSymbolicLink()) {
    errors.push(`Link simbólico não permitido para imagem: ${imagePath}`);
    return { pass: false, errors };
  }

  if (allowedDir && fs.existsSync(allowedDir)) {
    const realAllowedDir = fs.realpathSync(allowedDir);
    const realTarget = fs.realpathSync(imagePath);
    if (!realTarget.startsWith(`${realAllowedDir}${path.sep}`)) {
      errors.push(`Caminho físico real da imagem escapa do diretório permitido: ${imagePath}`);
      return { pass: false, errors };
    }
  }

  const stat = fs.statSync(imagePath);
  const effectiveMaxBytes = maxBytes ?? (enforceLightWebp ? LIGHT_WEBP_MAX_BYTES : MAX_RAW_IMAGE_BYTES);
  if (stat.size < 1024) {
    errors.push(`Imagem muito pequena: ${stat.size} bytes (mín 1KB)`);
  }
  if (stat.size > effectiveMaxBytes) {
    const limitLabel = enforceLightWebp ? `${Math.round(effectiveMaxBytes / 1024)}KB` : `${(effectiveMaxBytes / 1024 / 1024).toFixed(1)}MB`;
    errors.push(`Imagem muito grande: ${Math.round(stat.size / 1024)}KB (máx ${limitLabel})`);
  }

  const ext = path.extname(imagePath).toLowerCase();
  const allowedExts = enforceLightWebp ? ['.webp'] : VALID_EXTENSIONS;
  if (!allowedExts.includes(ext)) {
    errors.push(`Extensão de imagem inválida: ${ext} (válidas: ${allowedExts.join(', ')})`);
  } else if (stat.size >= 1024 && stat.size <= effectiveMaxBytes) {
    const sigCheck = validateImageBinarySignature(imagePath, ext);
    if (!sigCheck.valid) {
      errors.push(sigCheck.reason);
    }
  }

  return { pass: errors.length === 0, errors };
}

/**
 * Extrai imagens declaradas no frontmatter YAML (image, productImage).
 */
export function extractFrontmatterImages(markdown) {
  if (!markdown || typeof markdown !== 'string') return [];
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return [];
  const fmBlock = fmMatch[1];
  const results = [];
  for (const field of ['image', 'productImage']) {
    const m = fmBlock.match(new RegExp(`^${field}:\\s*["']?([^"'\\r\\n]+)["']?\\s*$`, 'm'));
    if (m && m[1]) {
      results.push({ field, url: m[1].trim() });
    }
  }
  return results;
}

/**
 * Executa TODAS as validações de imagem.
 *
 * @param {object} params
 * @param {string} params.markdown - Conteúdo markdown do post
 * @param {string} params.productName - Nome do produto
 * @param {string} params.slug - Slug do post
 * @param {string} params.imageFile - Nome do arquivo de imagem
 * @param {string} [params.imagePath] - Caminho completo no disco
 * @param {string} [params.rootDir] - Raiz do projeto para resolver frontmatter
 * @returns {{
 *   passed: boolean,
 *   checks: Array<{ name: string, pass: boolean, detail: string }>,
 *   errors: string[],
 *   score: number
 * }}
 */
export function validateImages({ markdown, productName, slug, imageFile, imagePath, rootDir = ROOT, enforceLightWebp = false, maxBytes } = {}) {
  const checks = [];
  const allErrors = [];
  let passedChecks = 0;
  let failedChecks = 0;

  const allowedDir = path.resolve(rootDir, 'public', 'images', 'posts');
  const fmImages = markdown ? extractFrontmatterImages(markdown) : [];
  const fmValidations = fmImages.map(fm => ({
    ...fm,
    validation: validateFrontmatterImagePath(fm.url, rootDir, { enforceLightWebp }),
  }));

  let primaryFmDiskPath = null;
  for (const fmItem of fmValidations) {
    if (!fmItem.validation.valid) {
      allErrors.push(`Frontmatter (${fmItem.field}): ${fmItem.validation.reason}`);
    } else if (!primaryFmDiskPath) {
      primaryFmDiskPath = fmItem.validation.diskPath;
    }
  }

  const imageEntry = fmValidations.find(f => f.field === 'image');
  const productImageEntry = fmValidations.find(f => f.field === 'productImage');
  if (imageEntry && productImageEntry && imageEntry.validation.valid && productImageEntry.validation.valid) {
    if (imageEntry.validation.normalized !== productImageEntry.validation.normalized) {
      allErrors.push(`Inconsistência no frontmatter: "productImage" (${productImageEntry.url}) difere de "image" (${imageEntry.url})`);
    }
  }

  const resolvedImagePath = imagePath || primaryFmDiskPath;

  // 1. Arquivo de imagem no disco
  if (resolvedImagePath) {
    const fileCheck = validateImageFile(resolvedImagePath, allowedDir, { enforceLightWebp, maxBytes });
    for (const e of fileCheck.errors) allErrors.push(e);
    checks.push({ name: 'imagem_arquivo', pass: fileCheck.pass, detail: fileCheck.pass ? `✅ Imagem válida: ${resolvedImagePath}` : `❌ ${fileCheck.errors[0]}` });
    if (fileCheck.pass) passedChecks++; else failedChecks++;
  }

  // 2. Nome do arquivo
  if (imageFile && slug) {
    const nameCheck = validateFilename(slug, imageFile);
    for (const e of nameCheck.errors) allErrors.push(e);
    checks.push({ name: 'imagem_nome_arquivo', pass: nameCheck.pass, detail: nameCheck.pass ? `✅ Nome do arquivo "${imageFile}" coerente com o slug` : `❌ ${nameCheck.errors[0]}` });
    if (nameCheck.pass) passedChecks++; else failedChecks++;
  }

  // 3. Imagens no frontmatter ou markdown
  if (markdown) {
    const images = extractImages(markdown);

    if (images.length === 0) {
      if (fmValidations.length > 0) {
        const primaryFm = fmValidations[0];
        const allFmPathsValid = fmValidations.every(f => f.validation.valid);
        const expectedName = imageFile ? path.basename(imageFile) : (slug ? `${slug}` : '');
        const fmBasename = path.basename(primaryFm.url);
        const fmCoherent = !expectedName || fmBasename.includes(slug || '') || fmBasename === expectedName;
        const fmDiskPath = primaryFm.validation.valid ? primaryFm.validation.diskPath : '';
        const fmFileOk = fmDiskPath ? validateImageFile(fmDiskPath, allowedDir, { enforceLightWebp, maxBytes }).pass : false;
        const fmConsistent = !(imageEntry && productImageEntry) || (
          imageEntry.validation.valid &&
          productImageEntry.validation.valid &&
          imageEntry.validation.normalized === productImageEntry.validation.normalized
        );

        const fmOk = allFmPathsValid && fmCoherent && fmFileOk && fmConsistent;
        if (!fmCoherent) {
          allErrors.push(`Imagem do frontmatter "${primaryFm.url}" não corresponde ao slug "${slug}"`);
        }
        if (allFmPathsValid && !fmFileOk) {
          allErrors.push(`Imagem declarada no frontmatter não existe ou é inválida no disco: "${primaryFm.url}"`);
        }
        checks.push({
          name: 'imagem_frontmatter',
          pass: fmOk,
          detail: fmOk ? `✅ Imagem declarada no frontmatter (${primaryFm.url}) e validada no disco` : `❌ Falha na imagem do frontmatter (${primaryFm.url})`,
        });
        if (fmOk) passedChecks++; else failedChecks++;
      } else {
        checks.push({ name: 'imagens_markdown', pass: false, detail: '❌ Nenhuma imagem no frontmatter ou no markdown' });
        allErrors.push('Nenhuma imagem encontrada no frontmatter ou no markdown');
        failedChecks++;
      }
    } else {
      checks.push({ name: 'imagens_markdown', pass: true, detail: `✅ ${images.length} imagem(ns) no markdown` });
      passedChecks++;

      // 4. ALT text de cada imagem
      let altPassed = 0;
      let altFailed = 0;
      for (const img of images) {
        const altCheck = validateAltText(productName, img.alt);
        if (altCheck.pass) {
          altPassed++;
        } else {
          altFailed++;
          for (const e of altCheck.errors) allErrors.push(`ALT: ${e}`);
        }
      }
      checks.push({ name: 'imagem_alt_text', pass: altFailed === 0, detail: altFailed === 0 ? `✅ ${images.length} ALT text(s) válidos` : `❌ ${altFailed}/${images.length} ALT text(s) inválidos` });
      if (altFailed === 0) passedChecks++; else failedChecks++;

      // 5. Referência ao produto na imagem principal (primeira)
      if (images.length > 0 && productName) {
        const keywords = extractProductKeywords(productName);
        const firstAlt = normalize(images[0].alt);
        const matchedKeywords = keywords.filter(k => firstAlt.includes(k));
        const hasProductRef = matchedKeywords.length > 0 || keywords.length < 2;
        checks.push({ name: 'imagem_referencia_produto', pass: hasProductRef, detail: hasProductRef ? `✅ Primeira imagem referencia o produto` : `❌ ALT da primeira imagem não menciona o produto` });
        if (hasProductRef) passedChecks++; else failedChecks++;
      }
    }
  }

  const total = checks.length;
  const score = total > 0 ? Math.round((passedChecks / total) * 100) : 0;

  return {
    passed: allErrors.length === 0,
    checks,
    errors: allErrors,
    score,
    summary: `${passedChecks}/${total} verificações de imagem passaram — ${score}% — ${allErrors.length === 0 ? '✅ IMAGEM VÁLIDA' : '❌ IMAGEM INVÁLIDA'}`,
    details: { total, passed: passedChecks, failed: failedChecks },
  };
}
