#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import { EventEmitter } from 'node:events';
import { buildRapidApiListingRequest, DEFAULT_RAPIDAPI_TIMEOUT_MS, extractFactsFromRapidApiResponse, fetchRapidApiMercadoLivre, shouldRetryRapidApi } from '../connectors/rapidapi-ml.js';
import { buildKnowledge } from '../content/knowledge-builder.js';
import { generateSuggestedFAQ } from '../content/normalizer.js';
import { construirPrompt } from '../../groq-service.js';
import { assertMinimumPromptFacts, cleanTitle, extractMercadoLivreListingData, formatGenerationObservability, inspectHtmlDiagnostics, slugify } from '../../novo-post.js';
import { buildManufacturerSpecQuery, buscarFichaFabricante } from '../../serper-service.js';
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

await runCase('Extrai atributos reais andes-table, JSON e descrição do anúncio ML', async () => {
  const html = `
    <table class="andes-table">
      <tr class="andes-table__row"><th class="andes-table__header">Marca</th><td class="andes-table__column">Arno</td></tr>
      <tr class="andes-table__row"><th class="andes-table__header">Diâmetro</th><td class="andes-table__column">40 cm</td></tr>
    </table>
    <script>{"attributes":[{"name":"Potência","value_name":"150 W"}]}</script>
    <div class="ui-pdp-description__content">Ventilador de mesa com 9 pás e grade removível para limpeza.</div>
  `;
  const data = extractMercadoLivreListingData(html);
  assert.ok(data.specs.some((s) => s.includes('**Marca:** Arno')));
  assert.ok(data.specs.some((s) => s.includes('**Diâmetro:** 40 cm')));
  assert.ok(data.specs.some((s) => s.includes('**Potência:** 150 W')));
  assert.ok(data.listingDescription.includes('Ventilador de mesa com 9 pás'));
});

await runCase('Prompt exige grounding em fatos verificados e proíbe enchimento histórico e claims', async () => {
  const { systemPrompt, userPrompt } = construirPrompt(
    {
      title: 'Ventilador Arno X-treme 9 Mesa 40cm Ve90',
      category: 'casa',
      store: 'Mercado Livre',
      specs: ['- **Diâmetro:** 40 cm'],
      listingDescription: 'Modelo de mesa 40 cm.',
      description: 'Guia prático sobre Ventilador Arno X-treme 9 Mesa 40cm Ve90.',
    },
    { nome: 'Guia de Decisão' },
    { titulo: 'Ventilador Arno X-treme 9 Mesa 40cm Ve90' },
    null
  );
  assert.match(systemPrompt, /nao informado pelo anuncio/i);
  assert.match(systemPrompt, /PROIBIDO enchimento historico/i);
  assert.match(systemPrompt, /PROIBIDO claim de disponibilidade ou entrega/i);
  assert.match(systemPrompt, /"faixa de preço"/i);
  assert.match(systemPrompt, /"disponível"/i);
  assert.match(systemPrompt, /"entrega rápida"/i);
  assert.match(systemPrompt, /"entrega grátis"/i);
  assert.match(systemPrompt, /"oferta"/i);
  assert.match(systemPrompt, /"promoção"/i);
  assert.match(userPrompt, /FATOS VERIFICADOS DO PRODUTO/);
  assert.match(userPrompt, /fatos_verificados_anuncio/);
  assert.match(userPrompt, /Diâmetro:\*\* 40 cm/);
});

await runCase('Reprova trecho real do PR #97 com claim de disponibilidade e entrega rápida na description', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-pr97-desc-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const mdPath = path.join(blogDir, 'ventilador-arno-x-treme-9-mesa-40cm-ve90.md');
    fs.writeFileSync(path.join(imgDir, 'ventilador-arno-x-treme-9-mesa-40cm-ve90.webp'), validWebp);
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Ventilador Arno X-treme 9 Mesa 40cm Ve90"\ndescription: "Conheça o Ventilador Arno X-treme 9 Mesa 40cm Ve90. Disponível no Mercado Livre com entrega rápida para todo o Brasil."\ncategory: casa\nimage: /images/posts/ventilador-arno-x-treme-9-mesa-40cm-ve90.webp\ndraft: true\n---\n\nGuia editorial.\n`,
      'utf8'
    );

    await assert.rejects(
      () => validateAndPrepareDraft({ mdPath, rootDir: tmpRoot }),
      (err) =>
        /claim proibido/i.test(err.message) &&
        /"Disponível no Mercado Livre" -> ".*Disponível no Mercado Livre com entrega rápida/i.test(err.message) &&
        /"entrega rápida" -> ".*entrega rápida para todo o Brasil/i.test(err.message)
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Reprova trecho real do PR #97 com linguagem de faixa de preço no corpo', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-draft-pr97-faixa-'));
  try {
    const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
    const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
    fs.mkdirSync(blogDir, { recursive: true });
    fs.mkdirSync(imgDir, { recursive: true });

    const mdPath = path.join(blogDir, 'ventilador-arno-limpo.md');
    fs.writeFileSync(path.join(imgDir, 'ventilador-arno-limpo.webp'), validWebp);
    fs.writeFileSync(
      mdPath,
      `---\ntitle: "Ventilador Arno X-treme 9"\ndescription: "Guia prático sobre Ventilador Arno X-treme 9."\ncategory: casa\nimage: /images/posts/ventilador-arno-limpo.webp\ndraft: true\n---\n\nOferece flexibilidade que nem todos os concorrentes de mesma faixa de preço apresentam.\n`,
      'utf8'
    );

    await assert.rejects(
      () => validateAndPrepareDraft({ mdPath, rootDir: tmpRoot }),
      (err) => /claim proibido/i.test(err.message) && /"faixa de preço" -> ".*concorrentes de mesma faixa de preço apresentam\."/i.test(err.message)
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runCase('Extrai atributos ML de tabela ui-vpp-striped-specs, JSON com campos intermediários e lista de características', async () => {
  const html = `
    <table class="ui-vpp-striped-specs__table">
      <tr class="ui-vpp-striped-specs__row"><th>Marca</th><td>Arno</td></tr>
      <tr class="ui-vpp-striped-specs__row"><th>Diâmetro</th><td>40 cm</td></tr>
    </table>
    <script>{"attributes":[{"id":"POWER","name":"Potência","value_id":null,"value_name":"150 W"},{"id":"SPEEDS","name":"Quantidade de velocidades","value_id":"3","value_name":"3"}]}</script>
    <ul><li class="ui-pdp-features__item">Quantidade de pás: 9</li></ul>
    <div class="ui-pdp-description__content">Ventilador de mesa com 9 pás e grade removível para limpeza.</div>
  `;
  const data = extractMercadoLivreListingData(html);
  assert.ok(data.specs.some((s) => s.includes('**Marca:** Arno')));
  assert.ok(data.specs.some((s) => s.includes('**Diâmetro:** 40 cm')));
  assert.ok(data.specs.some((s) => s.includes('**Potência:** 150 W')));
  assert.ok(data.specs.some((s) => s.includes('**Quantidade de velocidades:** 3')));
  assert.ok(data.specs.some((s) => s.includes('**Quantidade de pás:** 9')));
  assert.ok(data.listingDescription.includes('Ventilador de mesa com 9 pás'));
});

await runCase('Não injeta benefícios genéricos (Economia de tempo) para produto sem fatos específicos', async () => {
  const knowledge = await buildKnowledge({
    product_name: 'Ventilador Arno X-treme 9 Mesa 40cm Ve90 Teste Offline',
    category: 'casa',
    active_ingredients: [],
    benefits: [],
    faq: [],
  });
  assert.deepEqual(knowledge.benefits, []);
});

await runCase('Prompt inclui fatos_fabricante_com_fonte e exige atribuição explícita', async () => {
  const { systemPrompt, userPrompt } = construirPrompt(
    {
      title: 'Ventilador Arno X-treme 9 Mesa 40cm Ve90',
      category: 'casa',
      store: 'Mercado Livre',
      specs: ['- **Diâmetro:** 40 cm'],
      fatosFabricante: {
        modelo_consultado: 'Ventilador Arno X-treme 9',
        fatos: [{ fonte_titulo: 'Site Oficial Arno', fonte_url: 'https://www.arno.com.br/ve90', trecho: 'Potência de 150W e 9 pás.' }],
      },
      description: 'Guia prático sobre Ventilador Arno X-treme 9 Mesa 40cm Ve90.',
    },
    { nome: 'Guia de Decisão' },
    { titulo: 'Ventilador Arno X-treme 9 Mesa 40cm Ve90' },
    null
  );
  assert.match(systemPrompt, /fatos_fabricante_com_fonte/);
  assert.match(systemPrompt, /atribua explicitamente/i);
  assert.match(userPrompt, /Site Oficial Arno/);
});

await runCase('Formata resumo de observabilidade com specs, fallback canônico, ficha do fabricante e total de fatos', async () => {
  const mlDiag = inspectHtmlDiagnostics('<div class="andes-table"><span>__PRELOADED_STATE__</span></div>', 'https://produto.mercadolivre.com.br/MLB-123');
  assert.equal(mlDiag.finalUrl, 'https://produto.mercadolivre.com.br/MLB-123');
  assert.equal(mlDiag.markers['andes-table'], true);
  assert.equal(mlDiag.markers['__PRELOADED_STATE__'], true);
  assert.equal(mlDiag.markers['ui-vpp-striped-specs'], false);

  const lines = formatGenerationObservability({
    specs: ['- **Marca:** Arno', '- **Diâmetro:** 40 cm'],
    mlDiagnostics: mlDiag,
    canonicalFallback: { attempted: true, status: 200, specsFound: 2, diagnostics: mlDiag },
    manufacturerEnrichment: {
      attempted: true,
      query: 'Ventilador Arno X-treme 9 ficha técnica especificações',
      rawCount: 2,
      fatos: [{ fonte_titulo: 'Manual Oficial Arno', fonte_url: 'https://www.arno.com.br/manual', trecho: '150 W' }],
      descartados: [{ fonte_titulo: 'Página sem snippet', fonte_url: 'https://exemplo.com', motivo: 'sem snippet' }],
      error: null,
    },
    promptFactsCount: 4,
    listingDescription: 'Descrição do anúncio.',
  });
  const joined = lines.join('\n');
  assert.match(joined, /Specs extraídas do anúncio: 2 \(Marca, Diâmetro\)/);
  assert.match(joined, /HTML ML inicial: url=https:\/\/produto\.mercadolivre\.com\.br\/MLB-123/);
  assert.match(joined, /presentes=\[andes-table, __PRELOADED_STATE__\]/);
  assert.match(joined, /Fallback página canônica ML: tentado \(HTTP 200, 2 specs/);
  assert.match(joined, /buscarFichaFabricante: disparado \| query="Ventilador Arno X-treme 9 ficha técnica especificações" \| brutos=2 \| aceitos=1 \| descartados=1/);
  assert.match(joined, /Manual Oficial Arno — https:\/\/www\.arno\.com\.br\/manual/);
  assert.match(joined, /Descartado \(sem snippet\): Página sem snippet/);
  assert.match(joined, /Fatos verificados enviados ao prompt: 4/);
});

await runCase('Dedup de marca na query do Serper e diagnóstico explícito quando chave ausente', async () => {
  assert.equal(
    buildManufacturerSpecQuery('Ventilador Arno X-treme 9', 'Arno'),
    'Ventilador Arno X-treme 9 ficha técnica especificações'
  );
  assert.equal(
    buildManufacturerSpecQuery('Ventilador X-treme 9', 'Arno'),
    'Ventilador X-treme 9 Arno ficha técnica especificações'
  );
  const res = await buscarFichaFabricante('Ventilador Arno X-treme 9', 'Arno', '');
  assert.equal(res.rawCount, 0);
  assert.deepEqual(res.fatos, []);
  assert.match(res.error, /SERPER_API_KEY/i);
});

await runCase('FAQ fundamentado omite perguntas genéricas para ventilador sem specs e elimina frases de template', async () => {
  const emptyFaq = generateSuggestedFAQ('Ventilador Arno X-treme 9 Mesa 40cm Ve90', 'casa', []);
  assert.deepEqual(emptyFaq, []);

  const groundedFaq = generateSuggestedFAQ('Ventilador Arno X-treme 9 Mesa 40cm Ve90', 'casa', [
    '- **Marca:** Arno',
    '- **Diâmetro:** 40 cm',
  ]);
  assert.equal(groundedFaq.length, 1);
  assert.match(groundedFaq[0].resposta, /Marca: Arno; Diâmetro: 40 cm/);
  assert.doesNotMatch(groundedFaq[0].resposta, /padrões de mercado|poucos concorrentes/i);

  const knowledge = await buildKnowledge({
    product_name: 'Ventilador Arno X-treme 9 Sem FAQ Generico Teste',
    category: 'casa',
    active_ingredients: [],
    benefits: [],
    faq: [],
  });
  assert.deepEqual(knowledge.faq, []);
});

await runCase('RapidAPI: monta requisição GET listing_url mercado-libre7, extrai fatos da fixture e pula sem RAPIDAPI_KEY', async () => {
  const req = buildRapidApiListingRequest({ itemId: 'MLB7691573592', apiKey: 'fake-key-test' });
  assert.equal(req.method, 'GET');
  assert.equal(req.host, 'mercado-libre7.p.rapidapi.com');
  assert.equal(
    req.endpoint,
    `https://mercado-libre7.p.rapidapi.com/listing_data?listing_url=${encodeURIComponent('https://produto.mercadolivre.com.br/MLB-7691573592')}`
  );
  assert.equal(req.body, undefined);
  assert.equal(req.headers['x-rapidapi-key'], 'fake-key-test');
  assert.equal(req.headers['x-rapidapi-host'], 'mercado-libre7.p.rapidapi.com');

  const extracted = extractFactsFromRapidApiResponse({
    title: 'Ventilador Arno X-treme 9 Mesa 40cm Ve90',
    pictures: [{ secure_url: 'https://http2.mlstatic.com/D_NQ_NP_123-F.webp' }],
    attributes: [
      { name: 'Marca', value_name: 'Arno' },
      { name: 'Potência', value_name: '150 W' },
      { name: 'Diâmetro', value_name: '40 cm' },
    ],
    description: { plain_text: 'Ventilador de mesa com 9 pás e grade removível.' },
  });
  assert.equal(extracted.title, 'Ventilador Arno X-treme 9 Mesa 40cm Ve90');
  assert.equal(extracted.imageUrl, 'https://http2.mlstatic.com/D_NQ_NP_123-F.webp');
  assert.equal(extracted.specs.length, 3);
  assert.ok(extracted.listingDescription.includes('9 pás'));

  const skipped = await fetchRapidApiMercadoLivre({ itemId: 'MLB7691573592', apiKey: '' });
  assert.equal(skipped.attempted, false);
  assert.equal(skipped.reason, 'RAPIDAPI_KEY ausente');
});

await runCase('Portão de fatos mínimos: reprova abaixo de 3 fatos e aprova com 3 ou mais', async () => {
  assert.throws(() => assertMinimumPromptFacts(0, 3), /Portão de fatos mínimos/i);
  assert.throws(() => assertMinimumPromptFacts(2, 3), /apenas 2 fato/i);
  assert.doesNotThrow(() => assertMinimumPromptFacts(3, 3));
});

await runCase('RapidAPI timeout/retry: 60s padrão, retenta 1x em timeout/5xx/rede e não retenta 4xx', async () => {
  assert.equal(DEFAULT_RAPIDAPI_TIMEOUT_MS, 60000);
  assert.equal(shouldRetryRapidApi({ reason: 'timeout', status: null }), true);
  assert.equal(shouldRetryRapidApi({ reason: 'erro de rede', status: null }), true);
  assert.equal(shouldRetryRapidApi({ reason: 'HTTP 503', status: 503 }), true);
  assert.equal(shouldRetryRapidApi({ reason: 'HTTP 404', status: 404 }), false);
  assert.equal(shouldRetryRapidApi({ reason: 'HTTP 415', status: 415 }), false);
  assert.equal(shouldRetryRapidApi({ reason: 'ok', status: 200 }), false);

  let callCount = 0;
  let tick = 1000;
  const retryTransport = (_url, _opts, cb) => {
    callCount++;
    const req = new EventEmitter();
    let timeoutFn = null;
    req.setTimeout = (_ms, fn) => { timeoutFn = fn; };
    req.destroy = () => {};
    req.end = () => {
      if (callCount === 1) {
        timeoutFn();
      } else {
        const res = new EventEmitter();
        res.statusCode = 200;
        cb(res);
        res.emit('data', JSON.stringify({ title: 'Ventilador Arno X-treme 9', attributes: [{ name: 'Marca', value_name: 'Arno' }] }));
        res.emit('end');
      }
    };
    return req;
  };

  const okAfterRetry = await fetchRapidApiMercadoLivre({
    itemId: 'MLB7691573592',
    apiKey: 'fake-key-test',
    requestFn: retryTransport,
    nowFn: () => (tick += 250),
  });
  assert.equal(okAfterRetry.attempts, 2);
  assert.equal(okAfterRetry.status, 200);
  assert.equal(okAfterRetry.elapsedMs > 0, true);
  assert.equal(okAfterRetry.data.title, 'Ventilador Arno X-treme 9');

  let calls415 = 0;
  const noRetry4xxTransport = (_url, _opts, cb) => {
    calls415++;
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.destroy = () => {};
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 415;
      cb(res);
      res.emit('data', '{"error":"bad"}');
      res.emit('end');
    };
    return req;
  };

  const noRetryRes = await fetchRapidApiMercadoLivre({
    itemId: 'MLB7691573592',
    apiKey: 'fake-key-test',
    requestFn: noRetry4xxTransport,
  });
  assert.equal(calls415, 1);
  assert.equal(noRetryRes.attempts, 1);
  assert.equal(noRetryRes.status, 415);
  assert.match(noRetryRes.error, /tentativas=1/);
});

console.log('='.repeat(60));
console.log(`📊 Resultado offline: ${passed}/${passed + failed}`);
if (failed > 0) {
  process.exit(1);
}
