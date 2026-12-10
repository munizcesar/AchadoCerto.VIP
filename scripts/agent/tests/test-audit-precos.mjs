#!/usr/bin/env node
/**
 * test-audit-precos.mjs — Testes unitários offline da detecção de preços comerciais em audit.js
 * Sem rede e usando apenas os.tmpdir() para arquivos temporários.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectCommercialPrices, runFinalAudit } from '../validators/audit.js';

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

console.log('🧪 TESTES OFFLINE — Audit Preços Comerciais');
console.log('='.repeat(60));

await runCase('detectCommercialPrices bloqueia menções a preços e urgência comercial', async () => {
  const dirtyMd = `
# Produto Teste
## Quanto custa
Encontramos por apenas R$ 299,90 ou 10x de 29,99 com 20% off só hoje.
`;
  const res = detectCommercialPrices(dirtyMd);
  assert.equal(res.pass, false);
  assert.ok(res.matches.length >= 4);
});

await runCase('detectCommercialPrices preserva especificações técnicas (mg, V, ml, BTU)', async () => {
  const cleanMd = `
# Suplemento 500mg e Climatizador 12000 BTU 127V
Frasco com 1000ml de solução. Consulte disponibilidade no marketplace.
`;
  const res = detectCommercialPrices(cleanMd);
  assert.equal(res.pass, true);
  assert.deepEqual(res.matches, []);
});

await runCase('runFinalAudit marca check sem_preco_comercial em rootDir temporário', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-audit-price-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const slug = 'produto-audit-teste';
    fs.writeFileSync(path.join(imgDir, `${slug}.webp`), Buffer.alloc(16, 1));

    fs.writeFileSync(
      path.join(blogDir, `${slug}.md`),
      '---\ntitle: "Produto"\n---\nValor de R$ 150,00.\n',
      'utf8'
    );
    const failAudit = runFinalAudit({
      slug,
      title: 'Produto',
      affiliateUrl: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20',
      category: 'casa',
      seoResult: { passed: true, errors: [] },
      historyCheck: { isDuplicate: false },
      rootDir: tmpRoot,
    });
    const failCheck = failAudit.checks.find(c => c.name === 'sem_preco_comercial');
    assert.ok(failCheck);
    assert.equal(failCheck.pass, false);

    fs.writeFileSync(
      path.join(blogDir, `${slug}.md`),
      '---\ntitle: "Produto"\n---\nConfira disponibilidade no marketplace.\n',
      'utf8'
    );
    const passAudit = runFinalAudit({
      slug,
      title: 'Produto',
      affiliateUrl: 'https://www.amazon.com.br/dp/B08L6QPNB8?tag=altivita-20',
      category: 'casa',
      seoResult: { passed: true, errors: [] },
      historyCheck: { isDuplicate: false },
      rootDir: tmpRoot,
    });
    const passCheck = passAudit.checks.find(c => c.name === 'sem_preco_comercial');
    assert.ok(passCheck);
    assert.equal(passCheck.pass, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
