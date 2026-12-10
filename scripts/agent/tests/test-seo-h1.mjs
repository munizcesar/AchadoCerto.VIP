#!/usr/bin/env node
import assert from 'assert';
import { runSeoGates } from '../validators/seo.js';

let passed = 0;
const total = 3;

const baseMeta = {
  title: 'Sérum Vitamina C Facial: O Que Ninguém Te Conta Antes de Comprar',
  description: 'Descubra por que o Sérum Vitamina C Facial se tornou um dos produtos mais comentados no cuidado com a pele. Análise completa com benefícios, ingredientes e dicas de uso.',
  slug: 'serum-vitamina-c-facial',
  category: 'beleza',
};

const validBodyWithoutH1 = [
  'O Sérum Vitamina C Facial tem se destacado no mercado de skincare por seus benefícios.',
  '',
  '## O que esperar do Sérum Vitamina C Facial',
  '',
  'A vitamina C é um ingrediente ativo amplamente estudado.',
  '',
  '## Benefícios e Resultados',
  '',
  'Os principais benefícios incluem proteção antioxidante.',
  '',
  '[Ver disponibilidade](https://amazon.com.br/dp/B08L6QPNB8)',
].join('\n');

// Caso 1: post sem H1 no corpo Markdown é aceito pela nova regra
const withoutH1 = runSeoGates({
  ...baseMeta,
  markdown: validBodyWithoutH1,
});
assert.strictEqual(withoutH1.pass, true, `Esperado pass=true sem H1, erros: ${withoutH1.errors.join('; ')}`);
assert.strictEqual(withoutH1.errors.length, 0);
console.log('✅ Caso 1: post sem H1 no corpo é aceito');
passed++;

// Caso 2: post com 1 H1 continua aceito (comportamento inalterado)
const withOneH1 = runSeoGates({
  ...baseMeta,
  markdown: `# Sérum Vitamina C Facial: Análise Completa\n\n${validBodyWithoutH1}`,
});
assert.strictEqual(withOneH1.pass, true, `Esperado pass=true com 1 H1, erros: ${withOneH1.errors.join('; ')}`);
console.log('✅ Caso 2: post com 1 H1 continua aceito');
passed++;

// Caso 3: múltiplos H1 seguem bloqueados
const withTwoH1 = runSeoGates({
  ...baseMeta,
  markdown: `# Primeiro H1\n\n# Segundo H1\n\n${validBodyWithoutH1}`,
});
assert.strictEqual(withTwoH1.pass, false);
assert.ok(withTwoH1.errors.some((e) => e.includes('Múltiplos H1')));
console.log('✅ Caso 3: múltiplos H1 seguem bloqueados');
passed++;

console.log(`\n📊 Resultado offline: ${passed}/${total}`);
