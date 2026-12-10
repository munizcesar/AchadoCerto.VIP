#!/usr/bin/env node
/**
 * test-quality-sanitize.mjs — Testes unitários offline do sanitizePostMarkdown em quality.js
 * Sem chamadas de rede e sem escrita em disco.
 */

import assert from 'node:assert/strict';
import { sanitizePostMarkdown } from '../validators/quality.js';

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

console.log('🧪 TESTES OFFLINE — Quality sanitizePostMarkdown');
console.log('='.repeat(60));

await runCase('Remove HTML/CSS residual e padrões monetários preservando frontmatter YAML', async () => {
  const dirty = [
    '---',
    'title: "Produto Teste"',
    'draft: true',
    '---',
    '<style>.aplus-v2 { color: red; }</style>',
    '<div class="promo">Texto principal com detalhe técnico 500mg.</div>',
    '.aplus-card { margin: 10px; }',
    'Oferta por R$ 199,90 ou 10x de 19,99 e preço de 200.',
    'Confira disponibilidade no marketplace.',
  ].join('\n');

  const out = sanitizePostMarkdown(dirty);
  assert.ok(out.startsWith('---\ntitle: "Produto Teste"\ndraft: true\n---\n'));
  assert.equal(out.includes('<style>'), false);
  assert.equal(out.includes('<div'), false);
  assert.equal(out.includes('.aplus-'), false);
  assert.equal(out.includes('R$ 199,90'), false);
  assert.equal(out.includes('10x de'), false);
  assert.ok(out.includes('500mg'));
  assert.ok(out.includes('Confira disponibilidade no marketplace.'));
});

await runCase('Mantém entrada já limpa sem alterar frontmatter ou texto válido', async () => {
  const clean = '---\ntitle: "Suplemento 500mg"\ndraft: true\n---\n\nDescrição técnica 127V e 1000ml.\n';
  const out = sanitizePostMarkdown(clean);
  assert.equal(out, clean);
});

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
