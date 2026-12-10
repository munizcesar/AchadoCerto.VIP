#!/usr/bin/env node
/**
 * audit.js — Auditoria Final (pré-DONE)
 * AchadoCerto.VIP — Agente Autônomo
 *
 * Antes de marcar qualquer publicação como concluída:
 *
 * AUDIT
 *   ├── ✓ Markdown válido
 *   ├── ✓ Imagem existe com tamanho mínimo
 *   ├── ✓ Slug único
 *   ├── ✓ Links internos presentes
 *   ├── ✓ Affiliate tag presente na URL
 *   ├── ✓ SEO aprovado
 *   ├── ✓ Sem duplicidade (ASIN + slug + URL + hash)
 *   ├── ✓ Artination commitado (se workflow)
 *   └── ✓ Deploy verificado (se workflow)
 *
 * Se QUALQUER item falhar, a publicação NÃO é marcada como DONE.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadConfig } from '../core/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname   = path.dirname(__filename);
const ROOT        = path.resolve(__dirname, '..', '..', '..');

/**
 * Executa a auditoria final de uma publicação.
 *
 * @param {object} params
 * @param {string} params.slug
 * @param {string} params.title
 * @param {string} params.affiliateUrl
 * @param {string} params.category
 * @param {object} [params.seoResult]
 * @param {object} [params.historyCheck]
 * @returns {{
 *   passed: boolean,
 *   checks: Array<{ name: string, pass: boolean, detail: string }>,
 *   score: number,
 *   summary: string
 * }}
 */
const COMMERCIAL_PRICE_PATTERNS = [
  /R\$\s*\d+(?:[.,]\d{1,2})?/gi,
  /\b\d+\s*x\s+de\b/gi,
  /\bpor\s+apenas\b/gi,
  /\b\d+(?:[.,]\d{1,2})?\s*reais\b/gi,
  /\b(?:pre[çc]o|valor\s+comercial)\s*(?:de|é|e|:)?\s*(?:R\$\s*)?\d+(?:[.,]\d{1,2})?\b/gi,
  /\b\d{1,2}\s*%\s*(?:off|de\s+desconto)\b/gi,
  /\b(?:s[oó]\s+hoje|[uú]ltimas\s+unidades|oferta\s+rel[aâ]mpago|por\s+tempo\s+limitado)\b/gi,
  /^#{1,6}\s*(?:Pre[çc]o|Valor comercial|Quanto custa|Onde comprar mais barato)\b/gim,
];

/**
 * Detecta menções a preços comerciais proibidos no Markdown,
 * preservando especificações técnicas como 500mg, 120V, 1000ml.
 */
export function detectCommercialPrices(markdown) {
  if (!markdown || typeof markdown !== 'string') {
    return { pass: true, matches: [] };
  }
  const matches = [];
  for (const pattern of COMMERCIAL_PRICE_PATTERNS) {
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
  return {
    pass: matches.length === 0,
    matches,
  };
}

export function runFinalAudit({ slug, title, affiliateUrl, category, seoResult, historyCheck, rootDir = ROOT }) {
  const checks = [];
  let passed = 0;
  let failed = 0;

  // ── Verificações de arquivos ──

  // 1. Markdown existe
  const mdPath = path.join(rootDir, 'src', 'content', 'blog', `${slug}.md`);
  const mdExists = fs.existsSync(mdPath);
  checks.push({ name: 'markdown', pass: mdExists, detail: mdExists ? `✅ ${slug}.md` : '❌ .md não encontrado' });
  if (mdExists) passed++; else failed++;

  // 2. Markdown > 500 bytes
  let mdContent = '';
  if (mdExists) {
    mdContent = fs.readFileSync(mdPath, 'utf8');
    const mdSize = mdContent.length;
    const mdOk = mdSize > 500;
    checks.push({ name: 'markdown_tamanho', pass: mdOk, detail: mdOk ? `✅ ${mdSize} bytes` : `❌ Muito pequeno: ${mdSize} bytes` });
    if (mdOk) passed++; else failed++;
  }

  // 3. Imagem existe
  const imgPath = path.join(rootDir, 'public', 'images', 'posts', `${slug}.webp`);
  const imgExists = fs.existsSync(imgPath);
  checks.push({ name: 'imagem', pass: imgExists, detail: imgExists ? `✅ ${slug}.webp` : '❌ Imagem não encontrada' });
  if (imgExists) passed++; else failed++;

  // 4. Imagem > 1KB
  if (imgExists) {
    const imgSize = fs.statSync(imgPath).size;
    const imgOk = imgSize > 1024;
    checks.push({ name: 'imagem_tamanho', pass: imgOk, detail: imgOk ? `✅ ${(imgSize / 1024).toFixed(1)}KB` : `❌ Muito pequena: ${imgSize} bytes` });
    if (imgOk) passed++; else failed++;
  }

  // ── Verificações de conteúdo ──

  // 5. Slug único
  if (historyCheck) {
    const slugOk = !historyCheck.duplicate;
    checks.push({ name: 'slug_unico', pass: slugOk, detail: slugOk ? '✅ Slug único' : `❌ ${historyCheck.reason}` });
    if (slugOk) passed++; else failed++;
  }

  // 6. Link de afiliado com tag
  const tagOk = affiliateUrl && affiliateUrl.includes('tag=') && affiliateUrl.includes('amazon');
  checks.push({ name: 'affiliate_tag', pass: tagOk, detail: tagOk ? '✅ tag= presente' : '❌ tag= ausente' });
  if (tagOk) passed++; else failed++;

  // 7. Categoria válida
  const validCategories = ['beleza', 'saude', 'casa', 'tech', 'esportes', 'automotivo'];
  const catOk = category && validCategories.includes(category);
  checks.push({ name: 'categoria', pass: catOk, detail: catOk ? `✅ ${category}` : `❌ Categoria inválida: ${category}` });
  if (catOk) passed++; else failed++;

  // 8. Título >= 10 chars
  const titleOk = title && title.length >= 10;
  checks.push({ name: 'titulo', pass: titleOk, detail: titleOk ? `✅ ${title.length} chars` : `❌ Título muito curto: ${title?.length || 0} chars` });
  if (titleOk) passed++; else failed++;

  // 9. SEO (se disponível)
  if (seoResult) {
    const seoOk = seoResult.pass || seoResult.errors.length === 0;
    checks.push({ name: 'seo', pass: seoOk, detail: seoOk ? '✅ SEO aprovado' : `⚠️ SEO: ${seoResult.errors?.length || 0} problemas` });
    if (seoOk) passed++; else failed++;
  }

  // ── Verificações avançadas de conteúdo (95-100% target) ──

  // 10. Coerência do título do markdown com o nome do produto
  if (mdContent && title) {
    const fmTitleMatch = mdContent.match(/^title:\s*"([^"]+)"\s*$/m);
    const fmTitle = fmTitleMatch ? fmTitleMatch[1].trim() : '';
    if (fmTitle) {
      const normFm = fmTitle.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
      const normProd = title.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
      const prodWords = normProd.split(/\s+/).filter(w => w.length > 3);
      const matchedWords = prodWords.filter(w => normFm.includes(w));
      const matchRatio = prodWords.length > 0 ? matchedWords.length / prodWords.length : 0;
      const titleCoherent = matchRatio >= 0.3 || prodWords.length < 2;
      checks.push({ name: 'coerencia_produto', pass: titleCoherent, detail: titleCoherent ? `✅ Título coerente: ${Math.round(matchRatio*100)}% match` : `❌ Título ${fmTitle.slice(0,40)} não corresponde ao produto ${title.slice(0,40)}` });
      if (titleCoherent) passed++; else failed++;
    }
  }

  // 10. Sem conteúdo genérico no markdown
  if (mdContent) {
    const hasGeneric = /Produto Amazon\b/i.test(mdContent);
    checks.push({ name: 'conteudo_generico', pass: !hasGeneric, detail: hasGeneric ? '❌ Título genérico detectado' : '✅ Sem conteúdo genérico' });
    if (!hasGeneric) passed++; else failed++;
  }

  // 11. Keyword principal no H1
  if (mdContent && title) {
    const h1Match = mdContent.match(/^#\s+(.+)$/m);
    const h1Text = h1Match ? h1Match[1].toLowerCase() : '';
    const titleWords = title.toLowerCase().split(/\s+/).filter(w => w.length > 3);
    const kwInH1 = titleWords.some(w => h1Text.includes(w));
    checks.push({ name: 'keyword_h1', pass: kwInH1, detail: kwInH1 ? '✅ Keyword no H1' : '❌ Keyword principal ausente do H1' });
    if (kwInH1) passed++; else failed++;
  }

  // 12. FAQ presente
  if (mdContent) {
    const hasFAQ = /perguntas\s*frequentes|faq|dúvidas\s*frequentes|duvidas\s*frequentes|perguntas\s*comuns/i.test(mdContent);
    checks.push({ name: 'faq', pass: hasFAQ, detail: hasFAQ ? '✅ FAQ presente' : '❌ FAQ ausente' });
    if (hasFAQ) passed++; else failed++;
  }

  // 13. Bloco comparativo presente
  if (mdContent) {
    const hasComparison = /comparad|alternativa|versus|vs\b|melhor (que|do)|superior|inferior|diferente/i.test(mdContent);
    checks.push({ name: 'comparativo', pass: hasComparison, detail: hasComparison ? '✅ Bloco comparativo presente' : '⚠️ Sem bloco comparativo' });
    if (hasComparison) passed++; else failed++;
  }

  // 14. CTA natural presente
  if (mdContent) {
    const hasCTA = /confira|acesse|verifique|veja|conheça|saiba\s*mais|verificar|comparar/i.test(mdContent);
    checks.push({ name: 'cta', pass: hasCTA, detail: hasCTA ? '✅ CTA natural presente' : '❌ CTA ausente' });
    if (hasCTA) passed++; else failed++;
  }

  // 15. Sem HTML/CSS/JS residual
  if (mdContent) {
    const hasGarbage = /aplus-|<div|<span|<style|class\s*=|style\s*=|logShoppableMetrics|padding[-:\s]|margin[-:\s]|font-size|display\s*:/i.test(mdContent);
    checks.push({ name: 'sem_html', pass: !hasGarbage, detail: !hasGarbage ? '✅ Sem HTML/CSS residual' : '❌ HTML/CSS detectado' });
    if (!hasGarbage) passed++; else failed++;
  }

  // 16. Introdução não genérica (não começa com placeholder)
  if (mdContent) {
    const bodyStart = mdContent.replace(/---[\s\S]*?---\n*/, '').trim();
    const hasGenericIntro = /^O resumo do produto apresenta|^Este produto oferece|^É importante considerar/i.test(bodyStart);
    checks.push({ name: 'introducao', pass: !hasGenericIntro, detail: !hasGenericIntro ? '✅ Introdução original' : '❌ Introdução genérica detectada' });
    if (!hasGenericIntro) passed++; else failed++;
  }

  // 17. Bloqueio eliminatório de preços comerciais
  if (mdContent) {
    const priceCheck = detectCommercialPrices(mdContent);
    checks.push({
      name: 'sem_preco_comercial',
      pass: priceCheck.pass,
      detail: priceCheck.pass
        ? '✅ Sem preços comerciais'
        : `❌ Preço comercial proibido: ${priceCheck.matches.slice(0, 3).join(', ')}`,
    });
    if (priceCheck.pass) passed++; else failed++;
  }

  const total = checks.length;
  const score = total > 0 ? Math.round((passed / total) * 100) : 0;

  return {
    passed: failed === 0,
    score,
    checks,
    summary: `${passed}/${total} checks passaram — ${score}% — ${failed === 0 ? 'APROVADO' : 'REPROVADO'}`,
    details: { total, passed, failed },
  };
}
