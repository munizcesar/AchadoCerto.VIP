#!/usr/bin/env node
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { processRewrittenContent } from '../agent.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-agent-rewrite-'));
let passed = 0;
const total = 2;

try {
  // Caso 1: entrada com HTML/CSS residual e padrões monetários -> saída limpa com frontmatter preservado
  const dirtyMarkdown = [
    '---',
    'title: "Produto Teste Rewrite"',
    'category: "beleza"',
    'draft: true',
    '---',
    '',
    '# Produto Teste Rewrite',
    '',
    '<style>.aplus-card { color: red; }</style>',
    '<div class="promo">Oferta imperdível</div>',
    'Este produto custa R$ 199,90 ou 10x de R$ 19,99 e vale muito a pena para uso diário.',
    '',
    '## Benefícios',
    '',
    'Ótimo custo-benefício para rotina diária.',
  ].join('\n');

  const dirtyRes = processRewrittenContent({
    rewrittenMarkdown: dirtyMarkdown,
    title: 'Produto Teste Rewrite',
    category: 'beleza',
    slug: 'produto-teste-rewrite',
    affiliateUrl: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20',
    imageFile: 'produto-teste-rewrite.webp',
  });

  assert.ok(dirtyRes.sanitized.startsWith('---\ntitle: "Produto Teste Rewrite"\ncategory: "beleza"\ndraft: true\n---\n'));
  assert.ok(!/<style|<div|\.aplus-card/i.test(dirtyRes.sanitized), 'HTML/CSS residual deve ser removido');
  assert.ok(!/R\$\s*199,90|10x de/i.test(dirtyRes.sanitized), 'Padrões monetários devem ser removidos');
  assert.ok(dirtyRes.qResult && typeof dirtyRes.qResult.pass === 'boolean');
  assert.ok(dirtyRes.seoResult && typeof dirtyRes.seoResult.pass === 'boolean');
  assert.ok(dirtyRes.editorialResult && typeof dirtyRes.editorialResult.passed === 'boolean');
  console.log('✅ Caso 1: processRewrittenContent remove HTML/CSS e padrões monetários preservando frontmatter');
  passed++;

  // Caso 2: entrada já limpa -> preservada inalterada (sem corromper texto ou frontmatter)
  const cleanMarkdown = [
    '---',
    'title: "Produto Limpo"',
    'category: "saude"',
    'draft: true',
    '---',
    '',
    '# Produto Limpo',
    '',
    '## Análise Técnica',
    '',
    'Conteúdo editorial limpo, sem HTML residual e sem preços fixos.',
    '',
  ].join('\n');

  const cleanRes = processRewrittenContent({
    rewrittenMarkdown: cleanMarkdown,
    title: 'Produto Limpo',
    category: 'saude',
    slug: 'produto-limpo',
    affiliateUrl: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20',
    imageFile: 'produto-limpo.webp',
  });

  assert.strictEqual(cleanRes.sanitized, cleanMarkdown);
  console.log('✅ Caso 2: entrada já limpa permanece inalterada');
  passed++;

  console.log(`\n📊 Resultado offline: ${passed}/${total}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
