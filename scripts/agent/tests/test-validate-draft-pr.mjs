#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import { cleanTitle, slugify } from '../../novo-post.js';
import { validateAndPrepareDraft } from '../validate-draft-pr.js';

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

console.log('🧪 TESTES OFFLINE — validate-draft-pr.js');
console.log('='.repeat(60));

const validWebp = await sharp({
  create: {
    width: 400,
    height: 300,
    channels: 3,
    noise: { type: 'gaussian', mean: 128, sigma: 30 },
  },
}).webp({ quality: 75 }).toBuffer();

const wideWebp = await sharp({
  create: {
    width: 1400,
    height: 900,
    channels: 3,
    noise: { type: 'gaussian', mean: 128, sigma: 2 },
  },
}).webp({ quality: 50 }).toBuffer();

await runCase('Aceita rascunho válido com draft: true e WebP leve <= 1200px e <= 200 KB', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-ok-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const mdPath = path.join(blogDir, 'produto-teste-ml.md');
    const imgPath = path.join(imgDir, 'produto-teste-ml.webp');
    fs.writeFileSync(imgPath, validWebp);
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Produto Teste ML"\ndescription: "Descrição"\ndate: 2026-12-17\ncategory: casa\nimage: /images/posts/produto-teste-ml.webp\ntags: [casa]\ndraft: true\naffiliateUrl: "https://meli.la/12345"\nproductImage: /images/posts/produto-teste-ml.webp\n---\n\nConteúdo.\n`,
      'utf8'
    );

    const res = await validateAndPrepareDraft({ mdPath, categoryOverride: 'beleza', rootDir: tmpRoot });
    assert.equal(res.slug, 'produto-teste-ml');
    assert.equal(res.mdRelPath, 'src/content/blog/produto-teste-ml.md');
    assert.equal(res.imgRelPath, 'public/images/posts/produto-teste-ml.webp');
    assert.equal(res.width, 400);
    assert.equal(res.height, 300);
    assert.ok(fs.readFileSync(mdPath, 'utf8').includes('category: beleza'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Rejeita artigo com draft: false', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-false-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const mdPath = path.join(blogDir, 'produto-publicado.md');
    fs.writeFileSync(path.join(imgDir, 'produto-publicado.webp'), validWebp);
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Produto Publicado"\ncategory: casa\nimage: /images/posts/produto-publicado.webp\ndraft: false\n---\n`,
      'utf8'
    );

    await assert.rejects(
      () => validateAndPrepareDraft({ mdPath, rootDir: tmpRoot }),
      /draft: true/i
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Rejeita imagem WebP acima de 1200px', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-wide-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const mdPath = path.join(blogDir, 'produto-largo.md');
    fs.writeFileSync(path.join(imgDir, 'produto-largo.webp'), wideWebp);
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Produto Largo"\ncategory: casa\nimage: /images/posts/produto-largo.webp\ndraft: true\n---\n`,
      'utf8'
    );

    await assert.rejects(
      () => validateAndPrepareDraft({ mdPath, rootDir: tmpRoot }),
      /1200px|Dimensões/i
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Rejeita imagem ausente no disco', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-noimg-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    fs.mkdirSync(blogDir, { recursive: true });
    const mdPath = path.join(blogDir, 'sem-imagem.md');
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Sem Imagem"\ncategory: casa\nimage: /images/posts/sem-imagem.webp\ndraft: true\n---\n`,
      'utf8'
    );

    await assert.rejects(
      () => validateAndPrepareDraft({ mdPath, rootDir: tmpRoot }),
      /Validação de imagem falhou/i
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Sanitiza preço do título antes de gerar título final e slug (caso real ventilador)', async () => {
  const tituloLimpo = cleanTitle('Ventilador Arno X-treme 9 Mesa 40cm Ve90 - R$ 377,11');
  assert.equal(tituloLimpo, 'Ventilador Arno X-treme 9 Mesa 40cm Ve90');
  assert.equal(slugify(tituloLimpo), 'ventilador-arno-x-treme-9-mesa-40cm-ve90');

  assert.equal(cleanTitle('Produto Exemplo R$377'), 'Produto Exemplo');
  assert.equal(cleanTitle('Liquidificador 1200W 127V (R$ 199,90)'), 'Liquidificador 1200W 127V');
  assert.equal(cleanTitle('Ventilador 40cm 127V 9 Pás'), 'Ventilador 40cm 127V 9 Pás');
});

await runCase('Reprova rascunho com preço comercial no título', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-pricetitle-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const mdPath = path.join(blogDir, 'ventilador-arno.md');
    fs.writeFileSync(path.join(imgDir, 'ventilador-arno.webp'), validWebp);
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Ventilador Arno - R$ 377,11"\ncategory: casa\nimage: /images/posts/ventilador-arno.webp\ndraft: true\n---\n\nConteúdo sem preço.\n`,
      'utf8'
    );

    await assert.rejects(
      () => validateAndPrepareDraft({ mdPath, rootDir: tmpRoot }),
      /preço comercial/i
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Reprova rascunho com artefato de preço no slug', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-priceslug-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const slug = 'ventilador-arno-x-treme-9-mesa-40cm-ve90-r-37711';
    const mdPath = path.join(blogDir, `${slug}.md`);
    fs.writeFileSync(path.join(imgDir, `${slug}.webp`), validWebp);
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Ventilador Arno X-treme 9"\ncategory: casa\nimage: /images/posts/${slug}.webp\ndraft: true\n---\n\nConteúdo sem preço.\n`,
      'utf8'
    );

    await assert.rejects(
      () => validateAndPrepareDraft({ mdPath, rootDir: tmpRoot }),
      /preço comercial/i
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Reprova rascunho com preço comercial no corpo', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-pricebody-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const mdPath = path.join(blogDir, 'ventilador-limpo.md');
    fs.writeFileSync(path.join(imgDir, 'ventilador-limpo.webp'), validWebp);
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Ventilador Limpo"\ncategory: casa\nimage: /images/posts/ventilador-limpo.webp\ndraft: true\n---\n\nDisponível por R$ 377,11 no marketplace.\n`,
      'utf8'
    );

    await assert.rejects(
      () => validateAndPrepareDraft({ mdPath, rootDir: tmpRoot }),
      /preço comercial/i
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) {
  process.exit(1);
}
