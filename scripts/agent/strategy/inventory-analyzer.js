/**
 * inventory-analyzer.js — Leitor Read-Only do Acervo Editorial e Detector de Duplicidade
 * AchadoCerto.VIP — Etapa 4B.19.6
 *
 * Correções da Etapa 4B.19.6:
 *  - Extração e comparação de marca, modelo (com normalização PE-38 / PE 38 / pe38)
 *    e variante/voltagem para não marcar modelos distintos (ex.: PCC20 vs PE-38)
 *    como DUPLICIDADE_PROVAVEL apenas por compartilharem termos da categoria.
 *  - Detecção de superficialidade por densidade de clichês e baixa densidade técnica
 *    mesmo em artigos com 3+ H2s, sem punir expressões ocasionais em textos ricos.
 *  - Reconhecimento de contexto em comparações históricas (ex.: "Diferente do antigo USB 2.0").
 */

import fs from 'fs';
import path from 'path';

const STOPWORDS = new Set([
  'a', 'o', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'na', 'no', 'nas', 'nos',
  'para', 'por', 'com', 'sem', 'um', 'uma', 'como', 'qual', 'quais', 'que', 'ou',
  'se', 'ao', 'aos', 'mais', 'menos', 'melhor', 'guia', 'sobre', 'entre', 'ante',
]);

const EQUIVALENT_TERMS = {
  refrigerador: 'geladeira',
  airfryer: 'fritadeira',
  climatizacao: 'climatizador',
  umidificacao: 'umidificador',
  voltagem: 'tensao',
  bivolt: 'tensao',
  suplementacao: 'suplemento',
  suplementos: 'suplemento',
};

const COMPOUND_REPLACEMENTS = [
  [/\bair[\s-]+fryers?\b/gi, 'fritadeira'],
  [/\bpanela(?:s)?\s+de\s+press[aã]o\s+el[eé]trica(?:s)?\b/gi, 'panela pressao eletrica'],
];

const RELATED_CATEGORIES = {
  esporte: 'esportes',
  lar: 'casa',
  guias: 'dicas',
};

const KNOWN_BRANDS = [
  'electrolux', 'mondial', 'britania', 'philips', 'walita', 'arno', 'wap',
  'dellamed', 'midea', 'samsung', 'lg', 'xiaomi', 'poco', 'karcher',
  'max titanium', 'growth', 'vitafor', 'natura', 'o boticario', 'brastemp',
  'consul', 'cadence', 'tramontina', 'lenovo', 'acer', 'dell', 'apple', 'motorola',
];

function normalizeCategory(cat) {
  const clean = String(cat || 'geral').toLowerCase().trim();
  return RELATED_CATEGORIES[clean] || clean;
}

/**
 * Extrai marca, código de modelo normalizado e voltagem de um texto editorial.
 * @param {string} text
 */
export function extractProductIdentity(text) {
  const clean = String(text || '');
  const lowerNorm = clean
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const brand = KNOWN_BRANDS.find(b => new RegExp(`\\b${b.replace(/\s+/g, '\\s+')}\\b`, 'i').test(lowerNorm)) || null;

  // Captura códigos como PE-38, PE 38, PCC20, AR12DYFAAWKNAZ, BLF08BS, QP1424
  // Ignora preposições/normas seguidas de número (ex.: "de 10A", "NBR 14136", "RDC 243", "FPS 50")
  const modelMatches = clean.match(/\b([A-Za-z]{1,4}[-\s]?\d{2,4}[A-Za-z0-9-]*)\b/g) || [];
  const NON_MODEL_PREFIXES = /^(?:de|do|da|dos|das|em|no|na|nos|nas|com|sem|por|para|ate|sob|nbr|rdc|iso|fps|usb|btu|dia|dias|ano|anos)$/i;
  const filteredModels = modelMatches
    .filter((raw) => {
      const prefix = raw.match(/^([A-Za-z]+)/)?.[1] || '';
      return !NON_MODEL_PREFIXES.test(prefix);
    })
    .map(m => m.toLowerCase().replace(/[\s-]+/g, ''))
    .filter(m => !/^(?:127v|220v|110v|202\d|100w|900w|120w|\d+l|\d+ml|\d+kg)$/i.test(m));

  const voltageMatch = lowerNorm.match(/\b(127\s?v|220\s?v|110\s?v|bivolt)\b/i);

  return {
    brand,
    models: Array.from(new Set(filteredModels)),
    primaryModel: filteredModels[0] || null,
    voltage: voltageMatch ? voltageMatch[1].replace(/\s+/g, '') : null,
  };
}

/**
 * Normaliza um token individual (acentos, plural/singular e equivalências controladas).
 */
export function normalizeEditorialToken(rawToken) {
  let t = String(rawToken || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');

  if (t.length < 3 || STOPWORDS.has(t)) return '';

  if (EQUIVALENT_TERMS[t]) {
    t = EQUIVALENT_TERMS[t];
  }

  if (t.length >= 5) {
    if (t.endsWith('oes') || t.endsWith('aes')) {
      t = `${t.slice(0, -3)}ao`;
    } else if (t.endsWith('ais')) {
      t = `${t.slice(0, -3)}al`;
    } else if (t.endsWith('eis')) {
      t = `${t.slice(0, -3)}el`;
    } else if (t.endsWith('is') && !t.endsWith('eis')) {
      t = `${t.slice(0, -2)}il`;
    } else if (/(?:ares|eres|ores|ires|ures)$/.test(t) && t !== 'pires') {
      t = t.slice(0, -2);
    } else if (t.endsWith('es') && !t.endsWith('tes') && !t.endsWith('res') && t !== 'simples') {
      t = t.slice(0, -2);
    } else if (t.endsWith('s') && !t.endsWith('ss') && t !== 'simples') {
      t = t.slice(0, -1);
    }
  } else if (t.length === 4 && t.endsWith('s')) {
    t = t.slice(0, -1);
  }

  return EQUIVALENT_TERMS[t] || t;
}

/**
 * Normaliza texto (incluindo palavras compostas) e extrai tokens normalizados.
 */
export function tokenizeEditorialText(text) {
  let prepared = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  for (const [pattern, replacement] of COMPOUND_REPLACEMENTS) {
    prepared = prepared.replace(pattern, replacement);
  }

  // Uniformiza códigos de modelo com hífen/espaço (ex.: PE 38 -> pe38, PE-38 -> pe38)
  prepared = prepared.replace(/\b([a-z]{1,4})[-\s](\d{2,4}[a-z0-9]*)\b/g, '$1$2');

  const rawParts = prepared
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/);

  const tokens = [];
  for (const part of rawParts) {
    const norm = normalizeEditorialToken(part);
    if (norm && !STOPWORDS.has(norm)) {
      tokens.push(norm);
    }
  }
  return tokens;
}

function parseSimpleFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { data: {}, body: raw };

  const yamlBlock = match[1];
  const body = match[2] || '';
  const data = {};

  for (const line of yamlBlock.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim();

    if (val.startsWith('[') && val.endsWith(']')) {
      data[key] = val
        .slice(1, -1)
        .split(',')
        .map(s => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
    } else {
      data[key] = val.replace(/^['"]|['"]$/g, '');
    }
  }
  return { data, body };
}

/**
 * Avalia qualidade estrutural e atualidade real de um artigo existente
 * considerando título + corpo, contexto histórico e densidade de clichês.
 */
export function assessExistingArticleQuality({
  title,
  slug,
  description,
  body,
  date,
  wordCount,
  h2Count,
  referenceYear = 2026,
}) {
  const confirmedIssues = [];
  const reviewSignals = [];
  const rawBody = String(body || '');
  const lowerBody = rawBody.toLowerCase();
  wordCount = Number.isFinite(wordCount) ? wordCount : (rawBody.trim() ? rawBody.trim().split(/\s+/).length : 0);
  h2Count = Number.isFinite(h2Count) ? h2Count : (rawBody.match(/^##\s+/gm) || []).length;

  // 1. Análise temporal conjunta (título + corpo)
  const titleYearMatch = `${title} ${slug}`.match(/\b(202[0-5])\b/);
  const bodyHasCurrentRevision = new RegExp(`\\b(?:revisad[oa]|atualizad[oa]|edi[cç][aã]o|em)\\s*(?:em\\s*)?${referenceYear}\\b`, 'i').test(rawBody) ||
    (date && String(date).startsWith(String(referenceYear)));

  if (titleYearMatch && !bodyHasCurrentRevision) {
    reviewSignals.push(`titulo_com_ano_anterior (${titleYearMatch[1]}) sem marcação de revisão em ${referenceYear}`);
  }

  // Sinais de tecnologia antiga com verificação de contexto histórico
  const legacyTechPatterns = [
    /\bwindows\s+(?:7|8|xp|vista)\b/gi,
    /\busb\s+2\.0\b/gi,
    /\bbluetooth\s+[23]\.0\b/gi,
    /\bandroid\s+[4-9]\b/gi,
    /\blan[cç]ad[oa]\s+em\s+201[0-9]\b/gi,
  ];
  const historicalContextRegex = /(?:diferente\s+d[oa]\s+antig[oa]|ao\s+contr[aá]rio\s+d[oa]|em\s+compara[cç][aã]o\s+(?:com|ao)|substituiu\s+o|evolu[cç][aã]o\s+d[oa]|antes\s+usava|antig[oa]\s+padr[aã]o|legado|superad[oa]\s+pel[oa])/i;

  const nonHistoricalLegacyHits = [];
  for (const re of legacyTechPatterns) {
    let m;
    while ((m = re.exec(rawBody)) !== null) {
      const ctxStart = Math.max(0, m.index - 65);
      const ctxEnd = Math.min(rawBody.length, m.index + m[0].length + 45);
      const snippet = rawBody.slice(ctxStart, ctxEnd);
      if (!historicalContextRegex.test(snippet)) {
        nonHistoricalLegacyHits.push(m[0]);
      }
    }
  }

  if (nonHistoricalLegacyHits.length > 0 && !bodyHasCurrentRevision) {
    reviewSignals.push(`possivel_tecnologia_ou_spec_antiga (${Array.from(new Set(nonHistoricalLegacyHits)).join(', ')})`);
  }

  // 2. Artigo muito curto e estruturalmente incompleto
  const hasThinBodyAndNoStructure = wordCount > 0 && wordCount < 180 && h2Count < 2;
  if (hasThinBodyAndNoStructure) {
    confirmedIssues.push(`curto_e_incompleto (${wordCount} palavras, ${h2Count} seções H2)`);
  }

  // 3. Superficialidade por densidade de clichês + baixa densidade técnica (independente de h2Count)
  const genericSignals = (lowerBody.match(/produto de alta qualidade|vale ressaltar|em conclusão|excelente escolha|no mercado atual|atendeu às necessidades|solução abrangente|faz toda a diferença/gi) || []).length;
  const technicalMarkers = (rawBody.match(/\b\d+(?:[.,]\d+)?\s?(?:W|V|L|ml|mg|g|kg|mm|cm|m|Hz|kWh|BTU|%|GB|mAh)\b/gi) || []).length;
  const clichePer1000 = wordCount > 0 ? (genericSignals / wordCount) * 1000 : 0;

  const isLongAndSuperficial = wordCount >= 450 && (
    (genericSignals >= 3 && technicalMarkers < 3) ||
    (clichePer1000 >= 4 && technicalMarkers < 2)
  );

  if (isLongAndSuperficial) {
    if (h2Count <= 1) {
      confirmedIssues.push(`longo_e_superficial (${wordCount} palavras, ${h2Count} H2, ${genericSignals} clichês, ${technicalMarkers} marcadores técnicos)`);
    } else {
      reviewSignals.push(`longo_e_superficial (${wordCount} palavras, ${h2Count} H2, ${genericSignals} clichês, ${technicalMarkers} marcadores técnicos)`);
    }
  }

  // 4. Descrição ausente ou muito curta
  if (!description || description.trim().length < 25) {
    confirmedIssues.push('descricao_ausente_ou_muito_curta');
  }

  let profile = 'COMPLETO_E_ADEQUADO';
  let reviewAction = 'NENHUMA';

  if (hasThinBodyAndNoStructure) {
    profile = 'CURTO_E_INCOMPLETO';
    reviewAction = 'ATUALIZAR';
  } else if (isLongAndSuperficial && h2Count <= 1) {
    profile = 'LONGO_E_SUPERFICIAL';
    reviewAction = 'ATUALIZAR';
  } else if (confirmedIssues.length > 0) {
    profile = 'INCOMPLETO';
    reviewAction = 'ATUALIZAR';
  } else if (isLongAndSuperficial) {
    profile = 'LONGO_E_SUPERFICIAL';
    reviewAction = 'REVISAR';
  } else if (reviewSignals.length > 0) {
    profile = 'REVISAR';
    reviewAction = 'REVISAR';
  } else if (wordCount < 350) {
    profile = 'CURTO_MAS_SUFICIENTE';
    reviewAction = 'NENHUMA';
  }

  return {
    profile,
    reviewAction,
    needsUpdate: reviewAction === 'ATUALIZAR',
    needsReview: reviewAction === 'REVISAR',
    issues: [...confirmedIssues, ...reviewSignals],
    confirmedIssues,
    reviewSignals,
  };
}

/**
 * Carrega o inventário editorial (artigos e produtos canônicos) em modo somente leitura.
 */
export function loadEditorialInventory({
  blogDir = path.resolve(process.cwd(), 'src/content/blog'),
  productsDir = path.resolve(process.cwd(), 'src/content/products'),
  referenceYear = 2026,
} = {}) {
  const articles = [];
  const products = [];
  const categoryCounts = {};

  if (blogDir && fs.existsSync(blogDir)) {
    const mdFiles = fs.readdirSync(blogDir).filter(f => f.endsWith('.md')).sort();
    for (const file of mdFiles) {
      const fullPath = path.join(blogDir, file);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const { data, body } = parseSimpleFrontmatter(raw);
      const slug = file.replace(/\.md$/i, '');
      const title = data.title || slug;
      const description = data.description || '';
      const category = normalizeCategory(data.category);
      const tags = Array.isArray(data.tags) ? data.tags : [];
      const wordCount = body.trim() ? body.trim().split(/\s+/).length : 0;
      const h2Count = (body.match(/^##\s+/gm) || []).length;
      const hasFaq = /^#{1,3}\s*.*(?:faq|perguntas\s+frequentes|d[úu]vidas)/im.test(body);
      const qualityAssessment = assessExistingArticleQuality({
        title,
        slug,
        description,
        body,
        date: data.date || null,
        wordCount,
        h2Count,
        referenceYear,
      });
      const identity = extractProductIdentity(`${title} ${description}`);

      categoryCounts[category] = (categoryCounts[category] || 0) + 1;

      articles.push({
        slug,
        url: `/blog/${slug}`,
        title,
        description,
        category,
        tags,
        date: data.date || null,
        wordCount,
        h2Count,
        hasFaq,
        identity,
        qualityAssessment,
        hasLegacyAffiliate: Boolean(data.affiliateUrl),
        tokens: new Set(tokenizeEditorialText(`${title} ${description} ${tags.join(' ')}`)),
      });
    }
  }

  if (productsDir && fs.existsSync(productsDir)) {
    const jsonFiles = fs.readdirSync(productsDir).filter(f => f.endsWith('.json')).sort();
    for (const file of jsonFiles) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(productsDir, file), 'utf8'));
        products.push({
          id: file.replace(/\.json$/i, ''),
          officialName: parsed.officialName || '',
          brand: parsed.brand || '',
          category: normalizeCategory(parsed.category),
          status: parsed.status || 'draft',
        });
      } catch {
        // Ignora JSON inválido sem interromper leitura
      }
    }
  }

  return {
    loadedAt: new Date().toISOString(),
    totalArticles: articles.length,
    totalProducts: products.length,
    categoryCounts,
    articles,
    products,
  };
}

/**
 * Compara uma oportunidade candidata com o inventário existente considerando
 * marca, modelo, variante, categoria e intenção editorial.
 */
export function analyzeInventoryOverlap(opportunity = {}, inventory = { articles: [] }) {
  const oppText = [
    opportunity.title || '',
    opportunity.topic || '',
    ...(Array.isArray(opportunity.keywords) ? opportunity.keywords : []),
  ].join(' ');
  const oppTokens = tokenizeEditorialText(oppText);
  const oppSet = new Set(oppTokens);
  const oppCategory = normalizeCategory(opportunity.category || opportunity.pillar || '');
  const oppIdentity = extractProductIdentity(`${opportunity.title || ''} ${opportunity.topic || ''}`);

  if (oppSet.size === 0) {
    return {
      duplicityRisk: 'NONE',
      duplicationType: 'TEMAS_DIFERENTES',
      maxSimilarity: 0,
      relatedArticles: [],
      exactOrNearDuplicate: false,
      updateCandidate: null,
    };
  }

  const matches = [];

  for (const art of inventory.articles || []) {
    const artSet = art.tokens instanceof Set
      ? art.tokens
      : new Set(tokenizeEditorialText(`${art.title} ${art.description} ${(art.tags || []).join(' ')}`));
    const artIdentity = art.identity || extractProductIdentity(`${art.title} ${art.description || ''}`);

    let intersection = 0;
    for (const tok of oppSet) {
      if (artSet.has(tok)) intersection++;
    }
    if (intersection === 0) continue;

    const coverage = intersection / oppSet.size;
    const union = new Set([...oppSet, ...artSet]).size;
    const jaccard = union > 0 ? intersection / union : 0;
    const sameCategory = !oppCategory || normalizeCategory(art.category) === oppCategory;
    const similarity = Number(((coverage * 0.65) + (jaccard * 0.35)).toFixed(3));

    const differentModels = Boolean(
      oppIdentity.primaryModel &&
      artIdentity.primaryModel &&
      oppIdentity.primaryModel !== artIdentity.primaryModel
    );
    const differentBrands = Boolean(
      oppIdentity.brand &&
      artIdentity.brand &&
      oppIdentity.brand !== artIdentity.brand
    );

    if (similarity >= 0.25) {
      matches.push({
        slug: art.slug,
        url: art.url,
        title: art.title,
        category: art.category,
        sameCategory,
        differentModels,
        differentBrands,
        similarity,
        coverage: Number(coverage.toFixed(3)),
        wordCount: art.wordCount || 0,
        qualityAssessment: art.qualityAssessment || null,
      });
    }
  }

  matches.sort((a, b) => b.similarity - a.similarity);
  const topMatches = matches.slice(0, 3);
  const top = topMatches[0] || null;
  const maxSimilarity = top?.similarity || 0;
  const topCoverage = top?.coverage || 0;

  let duplicationType = 'TEMAS_DIFERENTES';
  let duplicityRisk = 'NONE';

  if (top && (top.differentModels || top.differentBrands)) {
    // Modelos/marcas distintos da mesma categoria são complementares ou sobreposição parcial, nunca duplicidade provável
    if (maxSimilarity >= 0.55) {
      duplicationType = 'SOBREPOSICAO_PARCIAL';
      duplicityRisk = 'MEDIUM';
    } else if (maxSimilarity >= 0.25) {
      duplicationType = 'COMPLEMENTAR';
      duplicityRisk = 'LOW';
    }
  } else if (maxSimilarity >= 0.78 && topCoverage >= 0.85) {
    duplicationType = 'DUPLICIDADE_EXATA';
    duplicityRisk = 'HIGH';
  } else if (maxSimilarity >= 0.62 || (topCoverage >= 0.8 && top?.sameCategory)) {
    duplicationType = 'DUPLICIDADE_PROVAVEL';
    duplicityRisk = 'HIGH';
  } else if (maxSimilarity >= 0.42) {
    duplicationType = 'SOBREPOSICAO_PARCIAL';
    duplicityRisk = 'MEDIUM';
  } else if (maxSimilarity >= 0.25) {
    duplicationType = 'COMPLEMENTAR';
    duplicityRisk = 'LOW';
  }

  const exactOrNearDuplicate = duplicityRisk === 'HIGH';
  const topNeedsUpdate = Boolean(top?.qualityAssessment?.needsUpdate);
  const updateCandidate = ((duplicityRisk === 'MEDIUM' || duplicityRisk === 'HIGH') && topNeedsUpdate)
    ? top
    : null;

  return {
    duplicityRisk,
    duplicationType,
    maxSimilarity,
    relatedArticles: topMatches,
    exactOrNearDuplicate,
    updateCandidate,
  };
}
