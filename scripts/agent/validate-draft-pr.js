#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

import { detectCommercialPrices } from './validators/audit.js';
import { assertMandatoryDraftFrontmatter } from './validators/draft-guard.js';
import { extractFrontmatterImages, LIGHT_WEBP_MAX_BYTES, validateImages } from './validators/image-validator.js';

const SLUG_PRICE_PATTERNS = [
  /(?:^|-)r-\d+(?:-|$)/i,
  /(?:^|-)\d+x-de(?:-|$)/i,
  /(?:^|-)(?:por-apenas|reais)(?:-|$)/i,
];

const FORBIDDEN_EDITORIAL_CLAIM_PATTERNS = [
  /\bdispon[ií]vel\s+no\s+(?:mercado\s+livre|amazon|magalu|shopee)\b/gi,
  /\b(?:em\s+estoque|pronta\s+entrega)\b/gi,
  /\b(?:entrega\s+r[aá]pida|entrega\s+gr[aá]tis|frete\s+gr[aá]tis|envio\s+imediato)\b/gi,
  /\bfaixa\s+de\s+pre[çc]o\b/gi,
  /\b(?:compre\s+agora|garanta\s+j[aá]|imperd[ií]vel|promo[çc][aã]o)\b/gi,
];

export function detectForbiddenEditorialClaims(markdown) {
  if (!markdown || typeof markdown !== 'string') {
    return { pass: true, matches: [] };
  }
  const matches = [];
  for (const pattern of FORBIDDEN_EDITORIAL_CLAIM_PATTERNS) {
    const found = markdown.match(pattern);
    if (found) {
      for (const m of found) {
        const clean = m.trim();
        if (clean && !matches.includes(clean)) {
          matches.push(clean);
        }
      }
    }
  }
  return { pass: matches.length === 0, matches };
}

function extractContextSnippet(text, index, matchLength, maxLen = 120) {
  const half = Math.max(20, Math.floor((maxLen - matchLength) / 2));
  const start = Math.max(0, index - half);
  const end = Math.min(text.length, index + matchLength + half);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < text.length ? '...' : '';
  const snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${prefix}${snippet}${suffix}`;
}

function collectDiagnosticOccurrences(markdown, terms) {
  const diagnostics = [];
  const lower = markdown.toLowerCase();
  for (const term of terms) {
    const needle = term.toLowerCase();
    let from = 0;
    let foundAny = false;
    while (from < lower.length) {
      const idx = lower.indexOf(needle, from);
      if (idx === -1) break;
      foundAny = true;
      const snippet = extractContextSnippet(markdown, idx, term.length, 120);
      diagnostics.push(`"${term}" -> "${snippet}"`);
      from = idx + needle.length;
    }
    if (!foundAny) {
      diagnostics.push(`"${term}"`);
    }
  }
  return diagnostics;
}
const __filename = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(__filename), '..', '..');
const MAX_DIMENSION = 1200;

export async function validateAndPrepareDraft({
  mdPath,
  categoryOverride = '',
  rootDir = DEFAULT_ROOT,
} = {}) {
  if (!mdPath) {
    throw new Error('Caminho do arquivo markdown (--md) é obrigatório.');
  }

  const resolvedMdPath = path.isAbsolute(mdPath) ? mdPath : path.resolve(rootDir, mdPath);
  if (!fs.existsSync(resolvedMdPath)) {
    throw new Error(`Arquivo markdown não encontrado: ${resolvedMdPath}`);
  }

  let markdown = fs.readFileSync(resolvedMdPath, 'utf8');

  const cleanCat = String(categoryOverride || '').trim().toLowerCase();
  if (cleanCat) {
    if (!/^[a-z0-9-]+$/.test(cleanCat)) {
      throw new Error(`Categoria inválida: "${categoryOverride}"`);
    }
    if (/^category:\s*.*$/m.test(markdown)) {
      markdown = markdown.replace(/^category:\s*.*$/m, `category: ${cleanCat}`);
      fs.writeFileSync(resolvedMdPath, markdown, 'utf8');
    }
  }

  assertMandatoryDraftFrontmatter(markdown, path.basename(resolvedMdPath));

  const slug = path.basename(resolvedMdPath, '.md');
  const priceCheck = detectCommercialPrices(markdown);
  const claimCheck = detectForbiddenEditorialClaims(markdown);
  const slugPriceMatches = SLUG_PRICE_PATTERNS.filter((re) => re.test(slug)).map(() => `slug:${slug}`);
  const textDiagnostics = collectDiagnosticOccurrences(markdown, [...priceCheck.matches, ...claimCheck.matches]);
  const slugDiagnostics = slugPriceMatches.map((s) => `"${s}" -> "slug '${slug}'"`);
  const allPolicyIssues = [...textDiagnostics, ...slugDiagnostics];
  if (allPolicyIssues.length > 0) {
    throw new Error(`Rascunho reprovado por conter padrão de preço comercial ou claim proibido: ${allPolicyIssues.join(' | ')}`);
  }

  const fmImages = extractFrontmatterImages(markdown);
  if (fmImages.length === 0) {
    throw new Error('Nenhuma imagem declarada no frontmatter (image/productImage).');
  }

  const imageFile = path.basename(fmImages[0].url);
  const titleMatch = markdown.match(/^title:\s*["']?([^"'\r\n]+)["']?\s*$/m);
  const productName = titleMatch ? titleMatch[1].trim() : slug;

  const imgResult = validateImages({
    markdown,
    productName,
    slug,
    imageFile,
    rootDir,
    enforceLightWebp: true,
    maxBytes: LIGHT_WEBP_MAX_BYTES,
  });

  if (!imgResult.passed) {
    throw new Error(`Validação de imagem falhou: ${imgResult.errors.join('; ')}`);
  }

  const resolvedImgPath = path.resolve(rootDir, 'public', 'images', 'posts', imageFile);
  const imgBuf = fs.readFileSync(resolvedImgPath);
  const meta = await sharp(imgBuf).metadata();
  if (meta.format !== 'webp' || !meta.width || !meta.height || meta.width > MAX_DIMENSION || meta.height > MAX_DIMENSION) {
    throw new Error(
      `Dimensões ou formato fora do padrão WebP leve (${meta.format}, ${meta.width}x${meta.height}, máx ${MAX_DIMENSION}px).`
    );
  }

  return {
    slug,
    mdRelPath: path.relative(rootDir, resolvedMdPath).replace(/\\/g, '/'),
    imgRelPath: path.relative(rootDir, resolvedImgPath).replace(/\\/g, '/'),
    sizeBytes: imgBuf.length,
    width: meta.width,
    height: meta.height,
  };
}

function parseArgs(argv) {
  const out = { md: '', category: '', githubOutput: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--md' && argv[i + 1]) out.md = argv[++i];
    else if (argv[i] === '--category' && argv[i + 1]) out.category = argv[++i];
    else if (argv[i] === '--github-output') out.githubOutput = true;
  }
  return out;
}

const isCliEntry = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isCliEntry) {
  const args = parseArgs(process.argv.slice(2));
  validateAndPrepareDraft({
    mdPath: args.md,
    categoryOverride: args.category,
  })
    .then((res) => {
      console.log(`✅ Rascunho validado: ${res.mdRelPath} | imagem ${res.imgRelPath} (${res.width}x${res.height}, ${res.sizeBytes} bytes)`);
      if (args.githubOutput && process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(
          process.env.GITHUB_OUTPUT,
          `slug=${res.slug}\nmd_path=${res.mdRelPath}\nimg_path=${res.imgRelPath}\n`,
          'utf8'
        );
      }
    })
    .catch((err) => {
      console.error(`❌ Falha na validação do rascunho: ${err.message}`);
      process.exit(1);
    });
}
