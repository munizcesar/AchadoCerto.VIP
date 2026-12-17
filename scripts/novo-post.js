#!/usr/bin/env node
/**
 * AchadoCertoVIP — Gerador automático de posts com IA
 *
 * USO (1 comando, só isso):
 *   npm run post "https://url-afiliado"
 *
 * Plataformas suportadas:
 *   ✅ Mercado Livre  (via API oficial)
 *   ✅ Amazon         (via PA-API 5.0 ou scraping melhorado)
 *   ✅ Magalu         (via scraping)
 *
 * Faz tudo:
 *  1. Detecta a plataforma automaticamente
 *  2. Busca nome, imagem e specs
 *  3. Busca contexto via Serper.dev (opcional)
 *  4. Gera conteúdo rico via Groq AI (temperature 0.1)
 *  5. Valida qualidade anti-genérico
 *  6. Baixa a foto do produto
 *  7. Gera o .md completo
 *  8. Faz git add + commit + push
 */

import https from 'https';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { config } from 'dotenv';
import { fileURLToPath } from 'url';

// Carrega .env do backend
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
config({ path: path.join(__dirname, '..', 'backend', '.env') });

// Importa módulos personalizados
import { selecionarArquetipo, gerarContextoVariacoes, ARQUETIPOS } from './content-archetypos.js';
import { buscarContextoProduto, buscarFichaFabricante, verificarStatusSerper } from './serper-service.js';
import { gerarConteudoPost } from './groq-service.js';
import { validarConteudo, corrigirAutomatico, analisarDetalhado } from './content-validator.js';
import { fetchAmazon as fetchAmazonHttp } from './amazon-service.js';
import { fetchAmazon as fetchAmazonPuppeteer } from './amazon-service-puppeteer.js';
import { normalizeProductData } from './agent/content/normalizer.js';
import { buildCanonicalProduct } from './agent/content/canonical-product.js';
import { buildKnowledge } from './agent/content/knowledge-builder.js';
import { createEditorialPlan } from './agent/content/editorial-planner.js';
import { acquireLock, releaseLock } from './agent/core/execution.js';
import { fetchRapidApiMercadoLivre } from './agent/connectors/rapidapi-ml.js';
import { convertToLightWebp } from './agent/media/webp-converter.js';
import { validateImageBufferSignature } from './agent/validators/image-validator.js';

// ── Carrega links de afiliado salvos ───────────────────────────────────────
function carregarProdutosAfiliados() {
  try {
    const filePath = path.join(__dirname, '..', 'data', 'produtos-afiliados.json');
    if (fs.existsSync(filePath)) {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      // Converte array de produtos para objeto com ID como chave
      const mapa = {};
      if (Array.isArray(data.produtos)) {
        data.produtos.forEach(prod => {
          mapa[prod.id] = prod.linkAfiliado;
        });
      }
      return mapa;
    }
  } catch (err) {
    console.log('   ⚠️  Erro ao carregar produtos salvos:', err.message);
  }
  return {};
}

const PRODUTOS_AFILIADOS = carregarProdutosAfiliados();

function addAffiliateCodeToMlUrl(url, code = 'muc1576372') {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes('mercadolivre.com.br') && !parsed.pathname.includes('/social/') && !parsed.pathname.includes('/sec/')) {
      if (!parsed.searchParams.has('affiliateCode')) {
        parsed.searchParams.set('affiliateCode', code);
      }
      return parsed.toString();
    }
  } catch (_) {}
  return url;
}

// ── Processa link de afiliado ──────────────────────────────────────────────
function processarLinkAfiliado(url, tipo = 'mercado-livre') {
  // Mercado Livre: Procura por link já gerado e salvo
  if (tipo === 'mercado-livre' && /mercadolivre\.com(\.br)?/.test(url)) {
    try {
      const mlMatch = url.match(/MLB-?(\d{6,12})/i);
      if (mlMatch) {
        const productId = mlMatch[1];
        if (PRODUTOS_AFILIADOS[productId]) {
          const linkAfiliado = PRODUTOS_AFILIADOS[productId];
          console.log(`   ✅ Link de afiliado encontrado: ${linkAfiliado}`);
          return linkAfiliado;
        }
      }
    } catch (err) {
      // Fallback silencioso
    }

    // Caso não exista link salvo, adiciona o código de afiliado ao produto
    const affiliateUrl = addAffiliateCodeToMlUrl(url);
    console.log(`   🔧 Usando fallback de afiliado ML: ${affiliateUrl}`);
    return affiliateUrl;
  }
  
  // Amazon e Magalu: Adiciona UTM
  if (['amazon', 'magalu'].includes(tipo)) {
    try {
      const urlObj = new URL(url);
      urlObj.searchParams.set('utm_source', 'achadocertovip');
      urlObj.searchParams.set('utm_medium', 'blog');
      urlObj.searchParams.set('utm_campaign', 'posts-ia');
      if (tipo) urlObj.searchParams.set('utm_id', tipo);
      return urlObj.toString();
    } catch {
      return url;
    }
  }
  
  return url;
}

// ── Sanitização de preços e CTA ───────────────────────────────────────────
function sanitizarConteudo(conteudo) {
  let sanitizado = conteudo;

  // Remove HTML/CSS garbage (Amazon A+ Content markup)
  sanitizado = sanitizado.replace(/<style[^>]*>[^<]*<\/style>/gi, '');
  sanitizado = sanitizado.replace(/<[^>]+>/g, '');
  sanitizado = sanitizado.replace(/\.aplus-[a-zA-Z0-9_-]+[^{]*\{[^}]*\}/g, '');
  sanitizado = sanitizado.replace(/#[a-zA-Z0-9_-]+\s*\{[^}]*\}/g, '');
  sanitizado = sanitizado.replace(/\.[a-zA-Z][a-zA-Z0-9_-]*\s*\{[^}]*\}/g, '');
  
  // Remove padrões monetários
  sanitizado = sanitizado.replace(/R\$\s*[\d.,]+/gi, '');
  sanitizado = sanitizado.replace(/\breais?\b|\bcentavos?\b/gi, '');
  sanitizado = sanitizado.replace(/\b\d+,\d{2}\b/g, '');
  sanitizado = sanitizado.replace(/preço\s*(?:é|de|:)?\s*\d+/gi, '');
  sanitizado = sanitizado.replace(/custa\s*(?:apenas|de)?\s*r?\$?\s*\d+/gi, '');
  
  // Remove linhas apenas com valores
  const linhas = sanitizado.split('\n');
  sanitizado = linhas.filter(l => !/^\s*[r$\d.,\s]+\s*$/i.test(l)).join('\n');
  sanitizado = sanitizado.replace(/\n{3,}/g, '\n\n').trim();

  // Remove linhas de CSS residuals (apenas sintaxe CSS explicita)
  sanitizado = sanitizado.split('\n').filter(l => {
    const trimmed = l.trim();
    // Remove linhas que sao apenas CSS selectors
    if (/^[.#][a-zA-Z0-9_-]/.test(trimmed)) return false;
    // Remove linhas que sao apenas declaracoes CSS (propriedade: valor;)
    if (/^(background|color|margin|padding|font|display|width|height|border)[\s-]*:/i.test(trimmed)) return false;
    if (/^[a-zA-Z0-9_-]+\s*\{[^}]*\}$/.test(trimmed)) return false;
    return true;
  }).join('\n');
  
  // NÃO injeta CTA automaticamente — o prompt editorial já inclui CTA natural quando necessário.
  // Não usar linguagem de vendedor ("aproveite", "compre", "clique aqui")
  return sanitizado;
}

// ── Helpers ────────────────────────────────────────────────────────────────

function decodeHtmlEntities(text) {
  return text
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export function slugify(text) {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim().replace(/\s+/g, '-').replace(/-+/g, '-')
    .slice(0, 60);
}

function isSuspiciousTitle(title) {
  if (!title) return true;
  const normalized = title.toLowerCase();
  const patterns = [
    /^produto amazon\b/i,
    /amazon\.com\.br/i,
    /todos os departamentos/i,
    /departamentos/i,
    /produto amazon [a-z0-9]{10}/i,
    /antes de comprar/i,
    /dispositivos kindle/i,
    /prime teste gratis/i,
  ];
  return patterns.some(re => re.test(normalized));
}

function get(urlStr, redirectCount = 0) {
  console.log(`→ HTTP GET ${urlStr} (redirects=${redirectCount})`);
  if (redirectCount > 8) throw new Error('Muitos redirecionamentos');
  return new Promise((resolve, reject) => {
    const lib = urlStr.startsWith('https') ? https : http;
    const req = lib.get(urlStr, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        'Accept': 'text/html,application/json,*/*',
        'Accept-Language': 'pt-BR,pt;q=0.9',
      }
    }, (res) => {
      console.log(`  ← ${res.statusCode} ${res.headers.location || ''}`);
      if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
        return resolve(get(res.headers.location, redirectCount + 1));
      }
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers, url: urlStr }));
    });
    req.on('error', reject);
    req.setTimeout(14000, () => { req.destroy(); reject(new Error('Timeout')); });
  });
}

const MAX_IMAGE_DOWNLOAD_BYTES = 10 * 1024 * 1024;

function fetchImageBuffer(imgUrl, redirectCount = 0) {
  if (redirectCount > 8) return Promise.reject(new Error('Muitos redirecionamentos na imagem'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };

    const lib = imgUrl.startsWith('https') ? https : http;
    const req = lib.get(imgUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        let nextUrl;
        try {
          nextUrl = new URL(res.headers.location, imgUrl).toString();
        } catch (err) {
          return done(reject, new Error(`URL de redirecionamento inválida: ${err.message}`));
        }
        return fetchImageBuffer(nextUrl, redirectCount + 1).then(
          val => done(resolve, val),
          err => done(reject, err)
        );
      }

      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return done(reject, new Error(`HTTP ${res.statusCode} ao baixar imagem`));
      }

      const contentLength = Number(res.headers['content-length'] || 0);
      if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_DOWNLOAD_BYTES) {
        req.destroy();
        return done(reject, new Error(`Imagem excede limite máximo de ${MAX_IMAGE_DOWNLOAD_BYTES} bytes`));
      }

      const chunks = [];
      let totalBytes = 0;
      res.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_IMAGE_DOWNLOAD_BYTES) {
          req.destroy();
          return done(reject, new Error(`Imagem excede limite máximo de ${MAX_IMAGE_DOWNLOAD_BYTES} bytes`));
        }
        chunks.push(chunk);
      });
      res.on('end', () => done(resolve, Buffer.concat(chunks)));
      res.on('error', (err) => done(reject, err));
    });

    req.on('error', (err) => done(reject, err));
    req.setTimeout(15000, () => {
      req.destroy();
      done(reject, new Error('Timeout imagem'));
    });
  });
}

export async function downloadImage(imgUrl, destPath, redirectCount = 0) {
  const rawBuffer = await fetchImageBuffer(imgUrl, redirectCount);
  if (rawBuffer.length < 500) {
    throw new Error(`Imagem inválida (${rawBuffer.length} bytes) — possível tracking pixel`);
  }

  const sigCheck = validateImageBufferSignature(rawBuffer);
  if (!sigCheck.valid) {
    throw new Error(`Imagem rejeitada na validação binária: ${sigCheck.reason}`);
  }

  const webpBuffer = await convertToLightWebp(rawBuffer);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, webpBuffer);
  return webpBuffer;
}

// ── Detecta plataforma ───────────────────────────────────────────────────

function detectPlatform(u) {
  if (/mercadolivre|mercadolibre|mercado livre|mlb|meli\.la/i.test(u)) return 'ml';
  if (/amazon\.com\.br|amzn\.to|amzn\.com/i.test(u))          return 'amazon';
  if (/magazineluiza|magalu|maga\.lu/i.test(u))                return 'magalu';
  return 'unknown';
}

// ── Mapeamento de categoria ──────────────────────────────────────────
// IMPORTANTE: retorna SEMPRE em minúsculo, sem acentos, sem espaços
// para bater exatamente com os filtros do Astro.
//
// PILARES PRIORITÁRIOS: beleza > saude > casa
// Esses três recebem boost extra e têm listas de override para termos
// que poderiam ser classificados erroneamente em outras categorias.

function mapCategory(name) {
  const n = (name || '').toLowerCase();

  // ══════════════════════════════════════════════════════════════════════════
  // OVERRIDE DIRETO — termos que SEMPRE pertencem a um pilar específico
  // independente do score. Evita falsos positivos em tech/casa/etc.
  // ══════════════════════════════════════════════════════════════════════════

  // Override BELEZA — produtos cosméticos/maquiagem/cabelo que podem
  // ser confundidos com outras categorias (ex: "base" → tech/construção)
  const belezaOverride = /\b(base líquida|base liquida|base compacta|base matte|base pó|base po|refil de base|refil base|bb cream|cc cream|tinted moisturizer|cushion|fond de teint|fond de|foundation)\b|\b(esmalte|batom|gloss labial|lip tint|delineador|rímel|rimel|mascara de cilios|mascara de cílios|sombra|paleta de sombra|primer facial|corretivo facial|blush|contorno facial|iluminador facial|bronzeador facial|pó facial|po facial|pó compacto|po compacto|translúcido facial|translucido facial)\b|\b(shampoo|condicionador|máscara capilar|mascara capilar|leave.?in capilar|finalizador capilar|óleo capilar|oleo capilar|tônico capilar|tonico capilar|ampola capilar|sérum capilar|serum capilar|reconstrutor|cronograma capilar)\b|\b(perfume feminino|perfume masculino|eau de parfum|eau de toilette|body splash|colônia|colonia feminina|colonia masculina|deo parfum)\b|\b(natura una|avon|eudora|mary kay|o boticário|boticário|boticario|quasar|malbec|egeo|kaiak|humor|floratta)\b/i;
  // Override BELEZA ANTES de saude — captura skincare com vitamina/ácido
  // Ex: "Sérum Vitamina C Facial" é beleza, não suplemento
  const belezaSkincareOverride = /\b(s[ée]rum|creme|loção|loçao|hidratante|protetor solar|facial)\b.*\b(vitamina|ácido|acido)\b|\b(vitamina|ácido|acido)\b.*\b(s[ée]rum|creme|loção|loçao|hidratante|protetor solar|facial)\b/i;
  if (belezaOverride.test(n) || belezaSkincareOverride.test(n)) {
    console.log(`   🎯 Override: beleza (match direto no nome)`);
    return 'beleza';
  }

  // Override SAÚDE — suplementos e medicamentos que poderiam cair em beleza/casa
  const saudeOverride = /\b(whey protein|whey isolado|whey concentrado|whey hidrolisado|proteína em pó|proteina em po|creatina monohidratada|bcaa essencial|pre.?treino|pré.?treino|pre workout|termogênico|termogenico|hipercalórico|hipercalorico|mass gainer|albumina em pó|albumina em po|caseína|caseina)\b|\b(vitamina[s]? [a-z0-9]+|complexo [bBcC]|multivitamínico|multivitaminico|ômega 3|omega 3|probiótico|probiotico|colágeno hidrolisado|colageno hidrolisado|ácido hialurônico oral|glucosamina|condroitina)\b/i;
  if (saudeOverride.test(n)) {
    console.log(`   🎯 Override: saude (match direto no nome)`);
    return 'saude';
  }

  // Override CASA — eletrodomésticos inequívocos
  const casaOverride = /\b(air ?fryer|fritadeira sem óleo|fritadeira sem oleo|microondas|micro.?ondas|geladeira|refrigerador frost free|lavadora de roupas|lava e seca|máquina de lavar|maquina de lavar|fogão|fogao a gas|cooktop|coifa de parede|aspirador robô|aspirador robo|purificador de água|purificador de agua|ferro de passar|ferro de engomar|panela de pressão|panela eletrica)\b/i;
  if (casaOverride.test(n)) {
    console.log(`   🎯 Override: casa (match direto no nome)`);
    return 'casa';
  }

  // ══════════════════════════════════════════════════════════════════════════
  // Sistema de pontuação para categorias (quando não há override direto)
  // Os 3 pilares (beleza, saude, casa) recebem peso base +1 extra
  // ══════════════════════════════════════════════════════════════════════════
  const scores = {
    tech: 0,
    saude: 0,
    casa: 0,
    esportes: 0,
    beleza: 0,
    automotivo: 0
  };

  // Boost base para os 3 pilares prioritários do site
  // Garante que, em caso de empate, eles sempre vencem sobre categorias secundárias
  scores.beleza += 0.5;
  scores.saude  += 0.5;
  scores.casa   += 0.5;
  
  // ══════════════════════════════════════════════════════════════════════════
  // TECH - Eletrônicos e tecnologia (expandido com subcategorias do ML)
  // ══════════════════════════════════════════════════════════════════════════
  const techWords = /celular|smartphone|iphone|samsung|xiaomi|motorola|poco|redmi|galaxy|tablet|ipad|notebook|laptop|macbook|dell|lenovo|acer|asus|tv |televisor|televisão|smart tv|4k|oled|tela|display|monitor|led|lcd|fone|headphone|earphone|earbuds|airpod|jbl|sony|beats|audio|áudio|som|caixa de som|soundbar|home theater|camera|câmera|webcam|gopro|filmadora|pc |computador|desktop|gabinete|processador|intel|amd|ryzen|placa de video|gpu|rtx|gtx|mouse|teclado|mousepad|gamer|rgb|mecânico|mecanico|microfone|streamer|podcast|alexa|echo|google home|chromecast|fire stick|roku|apple tv|kindle|leitor|e-reader|console|playstation|ps4|ps5|xbox|nintendo|switch|controle|joystick|gamepad|ssd|hd externo|hd |pendrive|pen drive|flash drive|memória|memoria ram|carregador|cabo usb|usb-c|tipo c|lightning|hdmi|bluetooth|wifi|roteador|modem|extensor|repetidor|switch de rede|no-break|estabilizador|fonte|powerbank|bateria externa|energia|projetor|datashow|impressora|scanner|multifuncional|toner|cartucho|tinta|alexa|assistente virtual|drone|gimbal|estabilizador de imagem|ring light|iluminação|iluminaçao para foto|tripé|tripe|suporte/;
  if (techWords.test(n)) scores.tech += 2;
  
  // ══════════════════════════════════════════════════════════════════════════
  // SAÚDE - Suplementos e produtos medicinais (expandido)
  // ══════════════════════════════════════════════════════════════════════════
  const saudeWords = /saúde|saude|suplemento|vitamina|vitaminico|proteína|proteina|creatina|colágen|colagen|colágeno|colageno|whey|whey protein|isolado|concentrado|hidrolisado|bcaa|amino|aminoacido|aminoácido|cápsulas|capsulas|softgel|medicamento|remédio|remedio|farmácia|farmacia|drogaria|glutamina|pre.?treino|pré.?treino|pre workout|cafeína|cafeina|termogênico|termogenico|queimador|fat burner|arginina|l-carnitina|carnitina|omega|omega 3|ômega|óleo de peixe|oleo de peixe|probiótico|probiotico|flora intestinal|multivitamínico|multivitaminico|complexo b|vitamina c|vitamina d|cálcio|calcio|magnésio|magnesio|zinco|ferro|melatonina|5-htp|triptofano|maca peruana|tribulus|zma|gh|hormônio|hormonio|anabolizante|testosterona|massa muscular|hipertrofia|definição|definiçao|emagrecimento|dieta|nutricional|nutrição|nutriçao|barra de proteína|proteina|shake|maltodextrina|dextrose|waxy maize|albumina|caseína|caseina|hipercalórico|hipercalorico|gainers|mass gainer|óxido nítrico|oxido nitrico|pump|vascularização|vascularizaçao|beta alanina|citrulina|arginina|cromo|picolinato|coenzima q10|ácido|acido hialurônico|hialuronico|biotina|colágeno|colageno hidrolisado|tipo ii|cartilagem|articulação|articulaçao|flex|saúde|saude articular|glucosamina|condroitina|msm/;
  if (saudeWords.test(n)) scores.saude += 2;
  
  // ══════════════════════════════════════════════════════════════════════════
  // CASA - Eletrodomésticos, móveis e itens do lar (expandido massivamente)
  // ══════════════════════════════════════════════════════════════════════════
  const casaWords = /casa|cozinha|lar|doméstico|domestico|residencial|móvel|movel|estante|rack|painel|mesa|cadeira|sofá|sofa|poltrona|puff|pufe|banqueta|criado.?mudo|guarda.?roupa|armário|armario|cômoda|comoda|gaveteiro|penteadeira|decora|decoração|decoraçao|enfeite|quadro|moldura|vaso|planta|artificial|lustre|pendente|arandela|abajur|luminária|luminaria|led|lampada|lâmpada|panela|jogo de panelas|antiaderente|inox|cerâmica|ceramica|ferro fundido|balde|pote|prato|tigela|talheres|garfo|faca|colher|copo|taça|taça|caneca|xícara|xicara|garrafa térmica|termica|marmita|pote hermético|hermetico|porta tempero|organizador|liquidificador|batedeira|mixer|processador|multiprocessador|espremedor|centrífuga|centrifuga|sanduicheira|grill|wafleira|cafeteira|máquina|maquina de café|cafe|expresso|nespresso|dolce gusto|chaleira|elétrica|eletrica|air ?fryer|fritadeira|sem óleo|oleo|forno elétrico|eletrico|micro.?ondas|microondas|fogão|fogao|cooktop|coifa|depurador|exaustor|geladeira|refrigerador|freezer|frost free|inverse|side by side|frigobar|adega|climatizador|ventilador|circulador|ar condicionado|split|portátil|portatil|umidificador|desumidificador|purificador de ar|aquecedor|climatizador|aspirador de pó|po|robô|robo|lavadora|lava e seca|secadora|tanquinho|lavadora de alta pressão|pressao|ferro de passar|vaporizador|tábua|tabua de passar|varal|colchão|colchao|box|sommier|espuma|molas|ensacadas|pillow top|travesseiro|almofada|lençol|lencol|edredom|cobertor|manta|jogo de cama|fronha|protetor de colchão|colchao|tapete|passadeira|capacho|cortina|persiana|blackout|varão|varao|suporte de cortina|toalha de banho|rosto|piso|mesa|lavabo|tapete de banheiro|organizador de banheiro|saboneteira|porta escova|lixeira|cesto|cabideiro|prendedor|varal|clipes|cesto de roupa|organizador multiuso|prateleira|nicho|gaveteiro|porta objetos|porta jóias|joias|relógio|relogio de parede|mesa|despertador|porta retrato|espelho|moldura|vela|aromatizador|difusor|essência|essencia|incenso|perfume de ambiente|sachê|sache|purificador|umidificador|jardim|vaso|cachepot|regador|mangueira|aspersor|tesoura de poda|ancinho|pá|pa|rastelo|ferramentas de jardim|grama artificial|deck|piso externo|churrasqueira|grill|forno de pizza|mesa de jardim|cadeira de praia|espreguiçadeira|espreguicadeira|ombrelone|guarda sol|piscina inflável|inflavel|boia|filtro de piscina|bomba|cloro|tratamento|capa de piscina|rede de proteção|proteçao|tela/;
  if (casaWords.test(n)) scores.casa += 2;
  
  // ══════════════════════════════════════════════════════════════════════════
  // ESPORTES - Fitness, atividades físicas e equipamentos (expandido)
  // ══════════════════════════════════════════════════════════════════════════
  const esportesWords = /esporte|fitness|treino|workout|academia|gym|musculação|musculaçao|legging|calça|calça de compressão|compressao|top|sutiã|sutia|esportivo|shorts|bermuda|regata|camiseta dry fit|dry|segunda pele|meião|meiao|meia de compressão|compressao|munhequeira|joelheira|tornozeleira|cotoveleira|faixa de compressão|compressao|luva de treino|grip|tênis|tenis|corrida|running|caminhada|trail|training|crossfit|funcional|chuteira|futsal|society|campo|bicicleta|bike|speed|mountain bike|mtb|speed|gravel|fixa|aro|quadro|guidão|guidao|pedal|selim|capacete|ciclocomputador|velocímetro|velocimetro|garmin|cateye|esteira|ergométrica|ergometrica|elétrica|eletrica|dobrável|dobravel|transport|residencial|profissional|muscula|halteres|halter|peso|anilha|barra|supino|rosca|bíceps|biceps|tríceps|triceps|barra ?fixa|dominadas|pull up|paralela|dip|elástico|elastico|mini band|thera band|faixa de resistência|resistencia|loop|extensor|tensor|mat|tapete|yoga|pilates|eva|borracha|nbr|pvc|colchonete|kimono|gi|judô|judo|jiu.?jitsu|karatê|karate|taekwondo|luva de boxe|muay thai|saco de pancada|bandagem|protetor bucal|caneleira|shin guard|tornozeleira|peso|corda de pular|speed rope|jump rope|roda abdominal|ab wheel|kettlebell|girya|medicine ball|bola suíça|suica|gym ball|pilates ball|disco de equilíbrio|equilibrio|bosu|balance|step|aeróbico|aerobico|fitball|bola de pilates|bola medicinal|slam ball|wall ball|power ball|disco de deslize|slide|disco olimpico|olímpico|olimpico|crossfit|supino|leg press|agachamento|cadeira extensora|flexora|polia|cabo|máquina|maquina de musculação|musculaçao|banco de supino|suporte|rack|gaiola|power rack|smith machine|barra olímpica|olimpica|ez|reta|trap bar|barra hexagonal|colchão|colchao de salto|tatame|eva|crossfit|funcional|battle rope|corda naval|tnt|trx|fita de suspensão|suspensao|ab strap|alça|alca abdominal|pegada|hand grip|presilha|clip|abraçadeira|abracadeira|trava|corrente|chain|top fitness|regata machão|machao|cavada|fitness|dry fit|legging|suplex|poliamida|lycra|térmica|termica|segunda pele|bermuda de compressão|compressao|short de treino|moletom|agasalho|jaqueta|corta vento|quebra vento|tênis|tenis de corrida|caminhada|training|crossfit|minimalista|chuteira|society|campo|futsal|patins|inline|quad|skate|longboard|cruiser|penny|capacete|joelheira|cotoveleira|luva|proteção|proteçao|bicicleta|bike|speed|mtb|mountain bike|aro 29|26|700c|quadro|suspensão|suspensao|freio disco|v-brake|guidão|guidao|selim|banco|pedal|clip|plataforma|pneu|câmara|camara|corrente|cassete|catraca|câmbio|cambio|alavanca|manete|garrafa|squeeze|caramanhola|suporte|capacete|luvas|sapatilha|ciclismo|triathlon|natação|nataçao|óculos|oculos|touca|maiô|maio|sunga|prancha|pull buoy|nadadeira|p[ée] de pato|snorkel|respirador/;
  if (esportesWords.test(n)) scores.esportes += 2;
  
  // ══════════════════════════════════════════════════════════════════════════
  // BELEZA - Cosméticos, cuidados pessoais e higiene (expandido massivamente)
  // ══════════════════════════════════════════════════════════════════════════
  const belezaWords = /beleza|cosm|estética|estetica|perfume|fragr|fragrância|fragrancia|eau de parfum|eau de toilette|eau de cologne|colônia|colonia|desodorante|deo |antitranspirante|antiperspirante|aerosol|roll.?on|stick|creme|body splash|body spray|cabelo|shampoo|xampu|condicionador|máscara|mascara capilar|leave.?in|finalizador|creme de pentear|óleo|oleo capilar|argan|coco|rícino|ricino|soro|ampola|tratamento|reconstrução|reconstruçao|cauterização|cauterizaçao|hidratação|hidrataçao|nutrição|nutriçao|repositor de massa|botox|alisamento|progressiva|relaxamento|tintura|coloração|coloraçao|descoloração|descoloraçao|pó|po descolorante|água oxigenada|agua|oxidante|revelador|tinta|tonalizante|matizador|purple|roxo|prata|shampoo desamarelador|tônico|tonico|spray|modelador|gel|mousse|pomada|cera|finalizador|ativador de cachos|definidor|difusor|secador|hair dryer|modelador|babyliss|prancha|chapinha|alisadora|ondulador|escova|pente|raquete|detangler|pink|pele|skin care|limpeza|sabonete líquido|liquido|barra|facial|esfoliante|scrub|tônico|tonico facial|água micelar|agua|demaquilante|removedor|bifásico|bifasico|sérum|serum|vitamina c|ácido|acido hialurônico|hialuronico|niacinamida|retinol|aha|bha|glicólico|glicolico|salicílico|salicilico|mandélico|mandelico|hidratante|creme facial|gel creme|loção|loçao|protetor solar|fps|fator de proteção|proteçao|bloqueador|antioxidante|anti.?idade|anti rugas|anti sinais|firmador|tensor|lift|preenchedor|primer|base|base líquida|liquida|pó|po compacto|translúcido|translucido|iluminador|highlighter|strobing|corretivo|camuflagem|contorno|blush|bronzeador|pó de sol|sol|batom|gloss|lip gloss|tint|mancha lábios|labios|lápis|lapis de boca|delineador labial|esfoliante labial|hidratante labial|bálsamo|balsamo|manteiga de cacau|vaselina|maquiagem|make|paleta de sombras|sombra|primer de olhos|delineador|eyeliner|lápis|lapis de olho|kajal|kohl|máscara|mascara de cílios|cilios|rímel|rimel|curvex|modelador de cílios|cilios|cola|alongamento|extensão|extensao|cílios|cilios postiços|posticos|tufinho|sobrancelha|lápis|lapis|henna|brow|gel fixador|máscara|mascara de sobrancelha|esmalte|unha|esmaltação|esmalte em gel|gelificado|risqué|risque|colorama|impala|top coat|base coat|extra brilho|secante|removedor|acetona|algodão|algodao|lixa|palito|empurrador|cutícula|cuticula|alicate|cortador|kit de manicure|óleo|oleo de cutícula|cuticula|creme para mãos|maos e pés|pes|hidratante corporal|loção|loçao|manteiga corporal|óleo|oleo corporal|esfoliante corporal|bucha|luva|sabonete|gel de banho|shower gel|body wash|espuma|mousse|sabonete líquido|liquido|barra|íntimo|intimo|glicerina|vegetal|barra de massagem|massageador|desodorante corporal|body splash|body mist|talco|pó|po|depilação|depilaçao|cera|roll.?on|quente|fria|depilatório|depilatorio|creme|lâmina|lamina|gilete|aparelho|barbeador|carga|refil|espuma de barbear|gel|pós.?barba|pos|after shave|balm|loção|loçao|aparador|trimmer|máquina|maquina de cortar cabelo|barba|nariz|orelha|pelos|elétrica|eletrica|recarregável|recarregavel|escova de dentes|creme dental|pasta|fio dental|enxaguante|antisséptico|antisseptico|clareador|branqueador|listerine|colgate|oral.?b|colgate|close up|protetor labial|bálsamo|balsamo|fps|rosa mosqueta|óleo|oleo essencial|aromaterapia|essência|essencia|difusor|boticário|boticario|natura|avon|eudora|mary kay|o boticário|boticario|quasar|malbec|egeo|kaiak|humor|floratta|lily|nativa spa|chronos|lumina|tododia|mamãe|mamae e bebê|bebe|cuide.?se bem|plant|erva doce|águas|aguas de colônia|colonia/;
  if (belezaWords.test(n)) scores.beleza += 2;
  
  // ══════════════════════════════════════════════════════════════════════════
  // AUTOMOTIVO - Peças, acessórios e manutenção de veículos (expandido)
  // ══════════════════════════════════════════════════════════════════════════
  const automotivoWords = /carro|automóvel|automovel|veículo|veiculo|auto|automotivo|moto|motocicleta|ciclomotor|scooter|pneu|aro 13|14|15|16|17|18|19|20|radial|diagonal|remold|recauchutado|goodyear|pirelli|michelin|continental|bridgestone|dunlop|firestone|óleo|oleo de motor|lubrificante|sintético|sintetico|semissintético|semissintetico|mineral|5w30|10w40|15w40|20w50|sae|api|castrol|mobil|shell|petronas|valvoline|texaco|filtro de óleo|oleo|ar|combustível|combustivel|cabine|ar condicionado|polen|carvão|carvao ativado|bateria|bateria automotiva|60ah|70ah|80ah|100ah|moura|heliar|tudor|acdelco|bosch|limpador de para.?brisa|parabrisa|palheta|bracinho|lavador|esguicho|fluido|reservatório|reservatorio|vela de ignição|igniçao|ngk|bosch|champion|denso|iridium|platina|platinada|amortecedor|suspensão|suspensao|dianteiro|traseiro|cofap|monroe|nakata|axios|original|freio|freios|disco|tambor|pastilha|lona|sapata|cilindro mestre|servo|fluido de freio|dot 3|dot 4|pinça|pinça|correia dentada|poly v|alternador|acessórios|acessorios|tensor|polia|radiador|água|agua|sistema de arrefecimento|ventoinha|sensor|válvula|valvula termostática|termostatica|mangueira|abraçadeira|abracadeira|tampa|reservatório|reservatorio de expansão|expansao|bomba d'água|dagua|bomba de combustível|combustivel|mecânica|mecanica|elétrica|eletrica|turbina|turbo|coletor|escapamento|downpipe|intercooler|admissão|admissao|filtro esportivo|k&n|vela|cabo de vela|bobina|módulo|modulo de ignição|igniçao|central|injeção|injeçao eletrônica|eletronica|bico injetor|válvula|valvula borboleta|tbi|sensor map|maf|sonda lambda|tps|iac|alternador|motor de arranque|partida|marcha|bateria|borne|cabo|fusível|fusivel|relé|rele|chicote elétrico|eletrico|lanterna|farol|lâmpada|lampada|h1|h3|h4|h7|h11|hb3|hb4|led|xenon|super branca|lampada de freio|pisca|placa|seta|milha|neblina|auxiliar|farol auxiliar|barra de led|strobo|giroflex|adesivo|película|insulfilm|blackout|fumê|fume|g5|g20|g35|proteção|proteçao|antirrisco|coating|vitrificação|vitrificaçao|ppf|paint protection film|cera|cristalizador|selante|polish|massa de polir|boina|politriz|refinador|removedor de riscos|clay bar|descontaminante|shampoo automotivo|lava.?autos|espuma|cera líquida|liquida|silicone|revitalizador de plástico|plastico|pneu|pretinho|hidratante|aromatizante|cheirinho|perfume automotivo|little trees|odorizador|purificador|difusor|tapete|protetor|pvc|borracha|carpete|personalizado|capa de banco|couro|neoprene|courvin|universal|sob medida|volante|esportivo|racing|couro legítimo|legitimo|costura|cabo de câmbio|cambio|cambio|manopla|freio de mão|mao|organizador de porta malas|malas|caixa|rede elástica|elastica|kit emergência|emergencia|triângulo|triangulo|macaco|chave de roda|extintor|cabo de bateria|jumper|pinga|rolo compressor|fita isolante|arame|fixador|parafuso|porca|abraçadeira|abracadeira|suporte veicular|celular|gps|copo|porta.?copos|carregador veicular|usb|tipo c|wireless|sem fio|fm|transmissor|bluetooth|aux|dashcam|câmera|camera automotiva|dvr|visão|visao noturna|full hd|sensor de ré|re|estacionamento|frontal|traseiro|4 sensores|6|8|câmera|camera|display|alarme|rastreador|bloqueador|trava|antifurto|volante|pedal|câmbio|cambio|tetra|chave canivete|telecomando|controle|som automotivo|rádio|radio|cd|dvd|mp3|usb|bluetooth|android auto|apple carplay|pioneer|jvc|sony|kenwood|positron|roadstar|alto.?falante|falante|subwoofer|woofer|tweeter|triaxial|coaxial|módulo|modulo|amplificador|potência|potencia|taramps|stetsom|boog|hertz|6 polegadas|6x9|12|15|18|capacitor|bateria estacionária|estacionaria|inversor|conversor|voltímetro|voltimetro|fiação|fiaçao|cabos rca|chicote|moldura|painel|aplique|adesivo|cromado|fibra de carbono|envelopamento|wrap|película|vinil|spoiler|aerofólio|aerofolio|difusor|para.?choque|choque|defletor|calha de chuva|tg poli|fiat|ford|chevrolet|gm|volkswagen|vw|renault|peugeot|citroën|citroen|hyundai|toyota|honda|nissan|jeep|ram|aditivo|condicionador de metais|bardahl|wynn's|stp|militec|arexons|arla 32|líquido|liquido de arrefecimento|fluido de freio|direção|direçao hidráulica|hidraulica|limpa vidros|limpa para.?brisa|removedor de insetos|cera|cristalizador|polish|desengraxante|multiuso|silicone/;
  if (automotivoWords.test(n)) scores.automotivo += 2;
  
  // Ajustes de priorização (evita ambiguidade) — pilares recebem +1 extra
  if (/celular|smartphone|notebook|tv|monitor|console|playstation|xbox|nintendo/.test(n)) scores.tech += 1;
  if (/suplemento|whey|creatina|proteína|proteina|bcaa|vitamina|colágen|colagen/.test(n)) scores.saude += 1;
  if (/perfume|colônia|colonia|desodorante|shampoo|maquiagem|batom|esmalte|base líquida|base liquida|natura|refil/.test(n)) scores.beleza += 1;
  if (/carro|moto|motor|pneu|óleo|oleo|freio|amortecedor/.test(n)) scores.automotivo += 1;
  if (/liquidificador|geladeira|fogão|fogao|air ?fryer|microondas/.test(n)) scores.casa += 1;
  if (/legging|tênis|tenis de corrida|halteres|esteira|bicicleta/.test(n)) scores.esportes += 1;
  
  // Retorna a categoria com maior pontuação — SEMPRE em minúsculo
  let maxScore = -1;
  let bestCategory = 'casa'; // Fallback neutro em minúsculo
  
  for (const [cat, score] of Object.entries(scores)) {
    if (score > maxScore) {
      maxScore = score;
      bestCategory = cat;
    }
  }
  
  // Log de alerta quando o produto não corresponde a NENHUMA categoria
  if (maxScore <= 1.5) {
    console.log(`   ⚠️  ALERTA: Produto "${(name || '').slice(0, 60)}" não corresponde a nenhuma categoria clara.`);
    console.log(`   Score máximo: ${maxScore}. Categoria atribuída: "${bestCategory}" (fallback).`);
    console.log('   ⚠️  Isto pode indicar um produto fora dos pilares do site.');
  }
  
  return bestCategory; // ex: 'beleza', 'tech', 'saude', 'casa', 'esportes', 'automotivo'
}

// ── Gera tags enriquecidas a partir do título e categoria ──────────────────
// Retorna array de strings (já slugificadas, sem duplicatas)

function buildTags(title, category) {
  const tags = new Set();
  tags.add(category); // sempre inclui a categoria como tag principal

  const t = (title || '').toLowerCase();

  // Beleza / cabelo
  if (/cabelo|capilar|hair/.test(t))          tags.add('cabelo');
  if (/shampoo|xampu/.test(t))                tags.add('shampoo');
  if (/condicionador/.test(t))                tags.add('condicionador');
  if (/máscara|mascara/.test(t))              tags.add('mascara-capilar');
  if (/leave.?in|finalizador/.test(t))        tags.add('finalizador');
  if (/kérastase|kerastase/.test(t))          tags.add('kerastase');
  if (/loreal|l'oréal/.test(t))              tags.add('loreal');
  if (/pantene/.test(t))                      tags.add('pantene');
  if (/tresemmé|treseme/.test(t))             tags.add('treseme');
  if (/reconstrução|reconstrucao/.test(t))    tags.add('reconstrucao');
  if (/hidratação|hidrataçao/.test(t))        tags.add('hidratacao');
  if (/perfume|fragrância|fragrancia/.test(t)) tags.add('perfume');
  if (/maquiagem|make/.test(t))               tags.add('maquiagem');
  if (/skincare|pele|facial/.test(t))         tags.add('skincare');

  // Tech
  if (/celular|smartphone/.test(t))           tags.add('smartphone');
  if (/notebook|laptop/.test(t))              tags.add('notebook');
  if (/fone|headphone|earbuds/.test(t))       tags.add('fone-de-ouvido');
  if (/tv |smart tv/.test(t))                 tags.add('smart-tv');
  if (/gamer/.test(t))                        tags.add('gamer');

  // Saúde
  if (/whey|proteína|proteina/.test(t))       tags.add('whey-protein');
  if (/suplemento/.test(t))                   tags.add('suplemento');
  if (/vitamina/.test(t))                     tags.add('vitamina');
  if (/creatina/.test(t))                     tags.add('creatina');

  // Esportes
  if (/bicicleta|bike/.test(t))               tags.add('bicicleta');
  if (/tênis|tenis de corrida/.test(t))       tags.add('tenis');
  if (/esteira/.test(t))                      tags.add('esteira');
  if (/yoga|pilates/.test(t))                 tags.add('yoga');

  // Casa
  if (/air ?fryer|fritadeira/.test(t))        tags.add('air-fryer');
  if (/cafeteira/.test(t))                    tags.add('cafeteira');
  if (/liquidificador/.test(t))               tags.add('liquidificador');
  if (/colchão|colchao/.test(t))              tags.add('colchao');

  // Automotivo
  if (/carro|auto/.test(t))                   tags.add('carro');
  if (/moto|motocicleta/.test(t))             tags.add('moto');
  if (/pneu/.test(t))                         tags.add('pneu');

  return [...tags];
}

export function cleanTitle(title) {
  // Decodifica entidades HTML primeiro (ex: &#x27; → ')
  let cleaned = decodeHtmlEntities(String(title || ''));

  // Remove padrões de preço comercial extraídos no título (ex: " - R$ 377,11", "R$377", "12x de R$ 35,00")
  cleaned = cleaned
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s*[-–|/:(]*\s*\b\d{1,2}\s*x\s*(?:de\s*)?R\$\s*[\d.,]+\s*\)?/gi, ' ')
    .replace(/\s*[-–|/:(]*\s*\bpor\s+(?:apenas\s+)?R\$\s*[\d.,]+\s*\)?/gi, ' ')
    .replace(/\s*[-–|/:(]*\s*R\$\s*\d+(?:[.,]\d{1,3})*(?:[.,]\d{1,2})?\s*\)?/gi, ' ')
    .replace(/\s*[-–|/:(]*\s*\b\d+(?:[.,]\d{1,2})?\s*reais\b\s*\)?/gi, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s*[-–|/:]+\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  
  // Remove cores comuns (no final da string)
  const colors = [
    'Cinza', 'Cinza-escuro', 'Preto', 'Branco', 'Azul', 'Verde', 'Vermelho', 
    'Amarelo', 'Rosa', 'Roxo', 'Laranja', 'Marrom', 'Bege', 'Dourado',
    'Prata', 'Prateado', 'Grafite', 'Chumbo', 'Cobre'
  ];
  
  // Remove cores que aparecem no final (com ou sem espaço antes)
  const colorPattern = new RegExp(`\\s+(${colors.join('|')})$`, 'i');
  cleaned = cleaned.replace(colorPattern, '');
  
  // Remove tamanhos/unidades redundantes no final (ex: "200 Ml" se já está no meio do título)
  cleaned = cleaned.replace(/\s+(ml|cm|mm|kg|g|l)$/i, '');
  
  return cleaned.trim();
}

const ML_HTML_MARKERS = [
  'andes-table',
  'ui-vpp-striped-specs',
  'ui-pdp-features',
  '__PRELOADED_STATE__',
  'value_name',
  'plain_text',
  'ui-pdp-description',
];

export function inspectHtmlDiagnostics(html, finalUrl = '') {
  const text = String(html || '');
  const markers = {};
  for (const marker of ML_HTML_MARKERS) {
    markers[marker] = text.includes(marker);
  }
  return {
    finalUrl: String(finalUrl || ''),
    htmlBytes: Buffer.byteLength(text, 'utf8'),
    markers,
  };
}

function formatMarkerFlags(markers = {}) {
  const present = [];
  const absent = [];
  for (const [k, v] of Object.entries(markers)) {
    if (v) present.push(k);
    else absent.push(k);
  }
  return `presentes=[${present.join(', ') || 'nenhum'}] ausentes=[${absent.join(', ') || 'nenhum'}]`;
}

export function extractSpecKeys(specs = []) {
  return (Array.isArray(specs) ? specs : [])
    .map((line) => {
      const m = String(line || '').match(/\*\*([^*:]+):\*\*/);
      return m ? m[1].trim() : null;
    })
    .filter(Boolean);
}

export function assertMinimumPromptFacts(promptFactsCount, minFacts = 3) {
  if (Number(promptFactsCount) < minFacts) {
    throw new Error(
      `Portão de fatos mínimos: apenas ${promptFactsCount} fato(s) verificado(s) disponível(is) para o prompt (mínimo exigido: ${minFacts}). Pipeline abortado antes de gerar artigo/abrir PR.`
    );
  }
}

export function formatGenerationObservability({
  specs = [],
  rapidApiDiagnostics = null,
  mlDiagnostics = null,
  canonicalFallback = null,
  manufacturerEnrichment = null,
  promptFactsCount = 0,
  listingDescription = '',
} = {}) {
  const keys = extractSpecKeys(specs);
  const lines = [
    `📊 [OBS] Specs extraídas do anúncio: ${specs.length}${keys.length ? ` (${keys.join(', ')})` : ' (nenhuma)'}`,
  ];

  if (rapidApiDiagnostics?.attempted) {
    lines.push(
      `📊 [OBS] RapidAPI ML: disparado (HTTP ${rapidApiDiagnostics.status ?? 'N/A'}, specs=${rapidApiDiagnostics.data?.specs?.length ?? 0}${rapidApiDiagnostics.error ? `, erro=${rapidApiDiagnostics.error}` : ''})`
    );
  } else {
    lines.push(
      `📊 [OBS] RapidAPI ML: não disparado (${rapidApiDiagnostics?.reason || 'RAPIDAPI_KEY ausente'})`
    );
  }

  if (mlDiagnostics) {
    lines.push(
      `📊 [OBS] HTML ML inicial: url=${mlDiagnostics.finalUrl || 'N/A'} | bytes=${mlDiagnostics.htmlBytes} | ${formatMarkerFlags(mlDiagnostics.markers)}`
    );
  }

  if (canonicalFallback?.attempted) {
    const cDiag = canonicalFallback.diagnostics;
    const extraInfo = cDiag
      ? ` | url=${cDiag.finalUrl || 'N/A'} | bytes=${cDiag.htmlBytes} | ${formatMarkerFlags(cDiag.markers)}`
      : '';
    lines.push(
      `📊 [OBS] Fallback página canônica ML: tentado (HTTP ${canonicalFallback.status ?? 'N/A'}, ${canonicalFallback.specsFound ?? 0} specs${extraInfo})`
    );
  } else {
    lines.push(`📊 [OBS] Fallback página canônica ML: não necessário (${specs.length} specs já extraídas)`);
  }

  if (manufacturerEnrichment?.attempted) {
    const fatos = manufacturerEnrichment.fatos || [];
    const descartados = manufacturerEnrichment.descartados || [];
    lines.push(
      `📊 [OBS] buscarFichaFabricante: disparado | query="${manufacturerEnrichment.query || ''}" | brutos=${manufacturerEnrichment.rawCount ?? 0} | aceitos=${fatos.length} | descartados=${descartados.length}${manufacturerEnrichment.error ? ` | erro=${manufacturerEnrichment.error}` : ''}`
    );
    for (const f of fatos) {
      lines.push(`   🔗 Aceito: ${f.fonte_titulo || 'Sem título'} — ${f.fonte_url || ''}`);
    }
    for (const d of descartados) {
      lines.push(`   ⏭️  Descartado (${d.motivo}): ${d.fonte_titulo || 'Sem título'} — ${d.fonte_url || ''}`);
    }
  } else {
    lines.push(`📊 [OBS] buscarFichaFabricante: não disparado (${manufacturerEnrichment?.reason || 'não aplicável'})`);
  }

  lines.push(
    `📊 [OBS] Fatos verificados enviados ao prompt: ${promptFactsCount} (anúncio=${specs.length}, descrição_anúncio=${listingDescription ? 1 : 0}, fabricante=${manufacturerEnrichment?.fatos?.length || 0})`
  );

  return lines;
}

export function extractMercadoLivreListingData(html) {
  const body = String(html || '');
  const specsMap = new Map();

  const addSpec = (rawName, rawVal) => {
    const name = decodeHtmlEntities(String(rawName || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const val = decodeHtmlEntities(String(rawVal || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!name || !val || name.length < 2 || name.length > 50 || val.length > 100) return;
    if (!specsMap.has(name.toLowerCase())) {
      specsMap.set(name.toLowerCase(), `- **${name}:** ${val}`);
    }
  };

  // 1. Pares <dt>/<dd>
  for (const m of body.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi)) {
    addSpec(m[1], m[2]);
  }

  // 2. Tabelas de ficha técnica do Mercado Livre (andes-table / ui-vpp-striped-specs / <tr><th><td>)
  for (const m of body.matchAll(/<tr[^>]*>[\s\S]*?<th[^>]*>([\s\S]*?)<\/th>[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>[\s\S]*?<\/tr>/gi)) {
    addSpec(m[1], m[2]);
  }

  // 3. JSON embutido (objetos de atributo com ou sem campos intermediários entre name e value_name)
  for (const m of body.matchAll(/\{[^{}]*"name"\s*:\s*"([^"]{2,50})"[^{}]*"value_name"\s*:\s*"([^"]{1,100})"[^{}]*\}/g)) {
    addSpec(m[1], m[2]);
  }

  // 4. Itens de lista com padrão "Chave: Valor" (ui-pdp-features / características destacadas)
  for (const m of body.matchAll(/<li[^>]*class="[^"]*(?:ui-pdp-features__item|ui-vpp-highlighted-specs)[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)) {
    const line = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const kv = line.match(/^([^:]{2,40}):\s*(.{1,100})$/);
    if (kv) addSpec(kv[1], kv[2]);
  }

  // 4. Descrição do anúncio
  let listingDescription = '';
  const descHtmlMatch = body.match(/<div[^>]*class="[^"]*ui-pdp-description__content[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  if (descHtmlMatch) {
    listingDescription = decodeHtmlEntities(descHtmlMatch[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 400);
  } else {
    const plainDescMatch = body.match(/"plain_text"\s*:\s*"([^"]{20,800})"/);
    if (plainDescMatch) {
      listingDescription = decodeHtmlEntities(plainDescMatch[1].replace(/\\n/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 400);
    }
  }

  return {
    specs: [...specsMap.values()].slice(0, 12),
    listingDescription,
  };
}

// ── Mercado Livre Scraping (fallback) ────────────────────────────────

async function fetchMLScraping(inputUrl, itemId) {
  console.log('   🔧 Usando scraping direto da página...');
  const res = await get(inputUrl);
  const body = res.body;

  // Título - múltiplas estratégias
  let title = 'Produto Mercado Livre';
  
  // Tenta JSON-LD primeiro
  const jsonLdMatch = body.match(/<script type="application\/ld\+json">({[^<]+product[^<]+})<\/script>/i);
  if (jsonLdMatch) {
    try {
      const data = JSON.parse(jsonLdMatch[1]);
      if (data.name) title = data.name;
    } catch(e) {}
  }
  
  // Tenta Open Graph
  if (title === 'Produto Mercado Livre') {
    const ogMatch = body.match(/<meta[^>]+property="og:title"[^>]+content="([^"]{5,200})"/);
    if (ogMatch) title = ogMatch[1].trim().replace(/ \| Mercado Livre$/i, '');
  }
  
  // Tenta title tag
  if (title === 'Produto Mercado Livre') {
    const titleMatch = body.match(/<title>([^<|]{5,200})/);
    if (titleMatch) title = titleMatch[1].trim().replace(/ \| Mercado Livre$/i, '');
  }
  
  // Tenta H1
  if (title === 'Produto Mercado Livre') {
    const h1Match = body.match(/<h1[^>]*>([^<]{5,200})<\/h1>/);
    if (h1Match) title = h1Match[1].trim();
  }

  // Imagem - múltiplas estratégias
  let imageUrl = '';
  const imgMatch = 
    body.match(/"image":"(https:\/\/http2\.mlstatic\.com[^"]+\.(?:jpg|webp))"/) ||
    body.match(/"secure_url":"(https:\/\/http2\.mlstatic\.com[^"]+\.(?:jpg|webp))"/) ||
    body.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) ||
    body.match(/"url":"(https:\/\/http2\.mlstatic\.com[^"]+\.(?:jpg|webp))"/);
  
  if (imgMatch) {
    imageUrl = imgMatch[1]
      .replace(/-[A-Z]\.(?:jpg|webp)$/, '-F.webp')
      .replace(/\.webp$/, '.webp');
  }

  let { specs, listingDescription } = extractMercadoLivreListingData(body);
  const mlDiagnostics = inspectHtmlDiagnostics(body, res.url || inputUrl);
  let canonicalFallback = { attempted: false, status: null, specsFound: 0, diagnostics: null };

  // Se a página inicial (ex.: link /social/) veio sem ficha técnica, tenta a página canônica do item apenas para leitura de specs
  if (specs.length === 0 && itemId) {
    canonicalFallback.attempted = true;
    try {
      const numId = String(itemId).replace(/^MLB-?/i, '');
      const itemPage = await get(`https://produto.mercadolivre.com.br/MLB-${numId}`);
      canonicalFallback.status = itemPage.status;
      canonicalFallback.diagnostics = inspectHtmlDiagnostics(itemPage.body || '', itemPage.url || '');
      if (itemPage.status === 200 && itemPage.body) {
        const extra = extractMercadoLivreListingData(itemPage.body);
        canonicalFallback.specsFound = extra.specs.length;
        if (extra.specs.length > 0) specs = extra.specs;
        if (!listingDescription && extra.listingDescription) listingDescription = extra.listingDescription;
      }
    } catch (_) {
      canonicalFallback.status = 'ERR';
    }
  }

  const cleanedTitle = cleanTitle(title.replace(/\s+/g, ' ')).slice(0, 150);
  const category = mapCategory(title);
  return {
    title: cleanedTitle,
    description: `Guia prático sobre ${cleanedTitle}: características informadas, critérios de escolha e para quem faz sentido.`,
    category,
    tags: buildTags(title, category),
    imageUrl,
    specs,
    listingDescription,
    mlDiagnostics,
    canonicalFallback,
    store: 'Mercado Livre',
    affiliateUrl: processarLinkAfiliado(inputUrl, 'mercado-livre'),
  };
}

// ── Mercado Livre (API oficial) ───────────────────────────────────────

async function fetchML(inputUrl) {
  console.log('🛒  Mercado Livre detectado...');
  const res = await get(inputUrl);
  const fullText = (res.headers.location || '') + res.body + inputUrl;
  const match = fullText.match(/MLB-?(\d{6,12})/i);
  if (!match) throw new Error('Não encontrei o ID. Use a URL completa da página do produto.');
  const itemId = 'MLB' + match[1];
  console.log('   ID:', itemId);

  // Fonte principal: RapidAPI Mercado Livre (mercado-libre7) quando RAPIDAPI_KEY estiver presente
  const rapidRes = await fetchRapidApiMercadoLivre({
    itemId,
    productUrl: res.url || inputUrl,
    apiKey: process.env.RAPIDAPI_KEY,
    apiHost: process.env.RAPIDAPI_HOST,
  });

  if (rapidRes.data && rapidRes.data.title) {
    const rTitle = cleanTitle(rapidRes.data.title);
    const category = mapCategory(rTitle);
    return {
      title: rTitle,
      description: `Guia prático sobre ${rTitle}: características informadas, critérios de escolha e para quem faz sentido.`,
      category,
      tags: buildTags(rTitle, category),
      imageUrl: rapidRes.data.imageUrl,
      specs: rapidRes.data.specs,
      listingDescription: rapidRes.data.listingDescription,
      rapidApiDiagnostics: rapidRes,
      store: 'Mercado Livre',
      affiliateUrl: processarLinkAfiliado(inputUrl, 'mercado-livre'),
    };
  }

  const api = await get(`https://api.mercadolibre.com/items/${itemId}`);
  if (api.status !== 200) {
    console.log(`   ⚠️  API retornou ${api.status}, tentando scraping direto...`);
    // Fallback: scraping da página
    const scraped = await fetchMLScraping(inputUrl, itemId);
    scraped.rapidApiDiagnostics = rapidRes;
    return scraped;
  }
  const item = JSON.parse(api.body);

  const pics = item.pictures || [];
  const imageUrl = pics.length
    ? (pics[0].url || pics[0].secure_url || '').replace(/-[A-Z]\.webp$/, '-F.webp')
    : '';

  const specs = (item.attributes || [])
    .filter(a => a.value_name && !['Linha','Cor','Modelo','Marca'].includes(a.name))
    .slice(0, 6)
    .map(a => `- **${a.name}:** ${a.value_name}`);

  let categoryNameFromApi = '';
  try {
    const c = await get(`https://api.mercadolibre.com/categories/${item.category_id}`);
    if (c.status === 200) categoryNameFromApi = JSON.parse(c.body).name;
  } catch(_) {}

  const combinedCategoryText = `${item.title} ${categoryNameFromApi}`.trim();
  const category = mapCategory(combinedCategoryText);

  const cleanedApiTitle = cleanTitle(item.title);
  return {
    title: cleanedApiTitle,
    description: `Guia prático sobre ${cleanedApiTitle}: características informadas, critérios de escolha e para quem faz sentido.`,
    category,
    tags: buildTags(item.title, category),
    imageUrl, specs,
    store: 'Mercado Livre',
    affiliateUrl: processarLinkAfiliado(inputUrl, 'mercado-livre'),
  };
}

// ── Amazon — Puppeteer primeiro, HTTP chain como fallback ──────────────

async function fetchAmazon(inputUrl) {
  // Tenta Puppeteer primeiro (resultado mais completo com JS renderizado)
  try {
    console.log('   🔄 Tentando Puppeteer...');
    const result = await fetchAmazonPuppeteer(inputUrl, {
      mapCategory,
      buildTags,
      cleanTitle,
      productName: process.env.PRODUCT_NAME_HINT,
    });
    console.log('   ✅ Puppeteer: dados obtidos com sucesso');
    return result;
  } catch (puppeteerError) {
    console.log(`   ⚠️  Puppeteer falhou: ${puppeteerError.message}`);
    console.log('   🔄 Fallback para HTTP chain (Serper + ML RapidAPI)...');
    // Fallback: HTTP chain com 6 etapas de fallback
    return await fetchAmazonHttp(inputUrl, {
      mapCategory,
      buildTags,
      cleanTitle,
      productName: process.env.PRODUCT_NAME_HINT,
    });
  }
}

// ── Magalu (scraping) ───────────────────────────────────────────────

async function fetchMagalu(inputUrl) {
  console.log('🏪  Magalu detectado...');
  const res  = await get(inputUrl);
  const body = res.body;

  // Título — vários padrões possíveis
  const titleM =
    body.match(/<h1[^>]*class="[^"]*product[^"]*"[^>]*>([^<]{5,200})<\/h1>/) ||
    body.match(/<h1[^>]*>([^<]{5,200})<\/h1>/) ||
    body.match(/"name":"([^"]{5,200})"/) ||
    body.match(/<title>([^<|]{5,120})/);
  const title = titleM
    ? titleM[1].trim().replace(/\s+/g,' ').replace(/ - Magazine Luiza.*/i,'').replace(/ \| Magalu.*/i,'')
    : 'Produto Magalu';

  // Imagem — tenta JSON-LD e meta tags
  const imgM =
    body.match(/"image":\s*"(https:\/\/[^"]+\.(?:jpg|jpeg|png|webp))"/) ||
    body.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) ||
    body.match(/src="(https:\/\/[^"]+\.(?:jpg|jpeg|png|webp))"/);
  const imageUrl = imgM ? imgM[1] : '';

  // Specs da tabela de características
  const specs = [];
  const rows  = body.matchAll(/<tr[^>]*>[\s\S]*?<th[^>]*>([^<]{3,60})<\/th>[\s\S]*?<td[^>]*>([^<]{1,100})<\/td>[\s\S]*?<\/tr>/g);
  for (const m of rows) {
    if (specs.length < 6) specs.push(`- **${m[1].trim()}:** ${m[2].trim()}`);
  }

  // Descrição via meta
  const descM = body.match(/<meta[^>]+name="description"[^>]+content="([^"]{10,200})"/);
  const description = descM
    ? descM[1].trim()
    : `Conheça o ${title}. Disponível no Magalu com entrega rápida.`;

  const category = mapCategory(title);
  return {
    title: cleanTitle(title),
    description,
    category,
    tags: buildTags(title, category),
    imageUrl, specs,
    store: 'Magalu',
    affiliateUrl: processarLinkAfiliado(inputUrl, 'magalu'),
  };
}

// ── Gera markdown com IA ──────────────────────────────────────────────────

async function generateMarkdown(produto, imageFile, slug) {
  const { title, description, category, tags, store, affiliateUrl } = produto;
  
  const today = new Date().toISOString().split('T')[0];
  
  // ── FASE 1: Pipeline Editorial Avançado ────────────────────
  console.log('\n[AUDIT] === FASE 1 INÍCIO ===');
  
  // 1. Constrói produto canônico (padronizado)
  const t1 = Date.now();
  const canonical = buildCanonicalProduct(produto);
  console.log(`[AUDIT] buildCanonicalProduct: ${Date.now() - t1}ms`);
  console.log(`   📋 Produto canônico: marca=${canonical.brand || 'N/A'}, subcategoria=${canonical.subcategory}`);

  // 2. Constrói conhecimento (cache + Serper)
  const t2 = Date.now();
  const knowledge = await buildKnowledge(canonical);
  console.log(`[AUDIT] buildKnowledge: ${Date.now() - t2}ms`);
  if (knowledge) {
    console.log(`   🧠 Knowledge: ${knowledge.benefits.length} benefícios, ${knowledge.faq.length} FAQ`);
  }

  // 3. Cria plano editorial (outline + SEO)
  const t3 = Date.now();
  const plan = createEditorialPlan(canonical, knowledge);
  console.log(`[AUDIT] createEditorialPlan: ${Date.now() - t3}ms`);
  console.log(`   📝 Plano editorial: ${plan.sections.length} seções, tom=${plan.tone}, intent=${plan.intent}`);
  console.log(`   🔑 Keyword primária: "${plan.primary_keyword}"`);

  // Anexa planejamento ao produto para o Groq
  produto.canonical = canonical;
  produto.knowledge = knowledge;
  produto.plan = plan;
  console.log('[AUDIT] === FASE 1 FIM ===\n');

  // ── Geração de conteúdo (mantida para compatibilidade) ─────
  
  // 4. Seleciona arquetipo baseado no produto
  const arquetipo = selecionarArquetipo(title);
  console.log(`   📚 Arquétipo: ${ARQUETIPOS[arquetipo].nome}`);
  
  // 5. Gera variações de conteúdo
  const variacoes = gerarContextoVariacoes(produto, arquetipo);
  
  // 6. Busca contexto e ficha do fabricante via Serper quando necessário
  let contextoSerper = null;
  const serperKey = process.env.SERPER_API_KEY;
  const manufacturerEnrichment = { attempted: false, reason: '', query: '', rawCount: 0, fatos: [], descartados: [], error: null };
  if (serperKey && serperKey !== 'sua-key-serper-aqui') {
    if ((produto.specs || []).length < 4) {
      manufacturerEnrichment.attempted = true;
      try {
        const fichaRes = await buscarFichaFabricante(title, canonical.brand, serperKey);
        produto.fatosFabricante = fichaRes;
        manufacturerEnrichment.query = fichaRes?.query || '';
        manufacturerEnrichment.rawCount = fichaRes?.rawCount ?? 0;
        manufacturerEnrichment.fatos = fichaRes?.fatos || [];
        manufacturerEnrichment.descartados = fichaRes?.descartados || [];
        manufacturerEnrichment.error = fichaRes?.error || null;
      } catch (e) {
        manufacturerEnrichment.error = e.message;
        console.log('   ⚠️  Busca de ficha técnica indisponível');
      }
    } else {
      manufacturerEnrichment.reason = `anúncio já possui ${(produto.specs || []).length} specs`;
    }
    if (!knowledge || knowledge.sources.length === 0) {
      try {
        contextoSerper = await buscarContextoProduto(title, category, serperKey);
      } catch (e) {
        console.log('   ⚠️  Serper indisponível, continuando sem contexto externo');
      }
    }
  } else {
    manufacturerEnrichment.reason = 'SERPER_API_KEY não configurada';
  }

  const promptFactsCount =
    (produto.specs?.length || 0) +
    (produto.listingDescription ? 1 : 0) +
    (manufacturerEnrichment.fatos?.length || 0);

  for (const obsLine of formatGenerationObservability({
    specs: produto.specs || [],
    rapidApiDiagnostics: produto.rapidApiDiagnostics || null,
    mlDiagnostics: produto.mlDiagnostics || null,
    canonicalFallback: produto.canonicalFallback || null,
    manufacturerEnrichment,
    promptFactsCount,
    listingDescription: produto.listingDescription || '',
  })) {
    console.log(obsLine);
  }

  assertMinimumPromptFacts(promptFactsCount, 3);
  
  // 7. Gera conteúdo via Groq
  const groqKey = process.env.GROQ_API_KEY;
  let conteudoGerado;
  
  try {
    conteudoGerado = await gerarConteudoPost(
      produto,
      ARQUETIPOS[arquetipo],
      variacoes,
      contextoSerper,
      groqKey
    );
  } catch (error) {
    console.log(`   ⚠️  Erro no Groq: ${error.message}. NÃO usando fallback genérico.`);
    // NUNCA usar fallback genérico — conteúdo de baixa qualidade prejudica SEO e reputação
    throw new Error(`Falha ao gerar conteúdo com IA: ${error.message}. Pipeline abortado.`);
  }
  
  // Verifica se o conteúdo foi gerado (pode retornar null sem lançar exceção)
  if (!conteudoGerado || conteudoGerado.length < 200) {
    throw new Error('Conteúdo IA retornou vazio ou muito curto. Pipeline abortado.');
  }
  
  // 5. Valida, corrige e sanitiza conteúdo
  let conteudoFinal = corrigirAutomatico(conteudoGerado);
  conteudoFinal = sanitizarConteudo(conteudoFinal); // Remove preços — CTA editorial é responsabilidade do prompt IA
  const validacao = validarConteudo(conteudoFinal);

  if (!validacao.aprovado) {
    throw new Error('Conteúdo não passou na validação de qualidade.');
  }

  // 6. Monta markdown completo com frontmatter
  // category e tags SEMPRE em minúsculo para bater com filtros do Astro
  const descricaoFinal = description.replace(/"/g, "'").slice(0, 155);
  const tagsFormatted = (tags && tags.length > 0 ? tags : [category]).join(', ');
  
  return `---
title: "${title.replace(/"/g, "'")}"
description: "${descricaoFinal}"
date: ${today}
category: ${category}
image: /images/posts/${imageFile}
tags: [${tagsFormatted}]
draft: true
affiliateUrl: "${affiliateUrl}"
productImage: /images/posts/${imageFile}
---

${conteudoFinal}

---

*Links deste post são afiliados. Você não paga nada a mais, mas nos ajuda a manter o site gratuito.*
`;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const inputUrl = process.argv[2];

  if (!inputUrl) {
    console.log('\n✨  AchadoCertoVIP — Gerador de Posts');
    console.log('\nUso:  npm run post "<url-afiliado>"');
    console.log('\nExemplos:');
    console.log('  npm run post "https://www.mercadolivre.com.br/..."  ← Mercado Livre');
    console.log('  npm run post "https://amzn.to/xyz"                  ← Amazon');
    console.log('  npm run post "https://www.magazineluiza.com.br/..." ← Magalu\n');
    process.exitCode = 0;
    return;
  }

  const platform = detectPlatform(inputUrl);
  if (platform === 'unknown') {
    console.error('\n❌ Plataforma não reconhecida.');
    console.error('Links suportados: mercadolivre.com.br | amzn.to | amazon.com.br | magazineluiza.com.br\n');
    process.exitCode = 1;
    return;
  }

  // 1. Busca produto
  let product;
  try {
    if      (platform === 'ml')     product = await fetchML(inputUrl);
    else if (platform === 'amazon') product = await fetchAmazon(inputUrl);
    else if (platform === 'magalu') product = await fetchMagalu(inputUrl);
    else                             throw new Error('Plataforma desconhecida');
  } catch (err) {
    console.error('\n❌ Erro ao buscar produto:', err.message, '\n');
    process.exitCode = 1;
    return;
  }

  // Normaliza dados do produto para contexto estruturado (enriquece prompt Groq)
  try {
    product.normalized = normalizeProductData(product);
    console.log(`   📊 Dados normalizados: marca=${product.normalized.marca || 'N/A'}, benefícios=${product.normalized.beneficios.length}`);
  } catch (normError) {
    console.log(`   ⚠️  Normalizador indisponível: ${normError.message}`);
    product.normalized = null;
  }

  if (isSuspiciousTitle(product.title)) {
    console.error('\n❌ Título do produto parece genérico ou inválido:');
    console.error('   ', product.title);
    process.exitCode = 1;
    return;
  }

  const slug = slugify(product.title);
  console.log('\n📝 Título    :', product.title);
  console.log('📂 Categoria :', product.category);
  console.log('🏷️  Tags      :', product.tags.join(', '));
  console.log('🔗 Slug      :', slug);

  // 2. Baixa imagem
  const imgDir  = path.join(process.cwd(), 'public', 'images', 'posts');
  if (!fs.existsSync(imgDir)) fs.mkdirSync(imgDir, { recursive: true });

  let imageFile = `${slug}.webp`;
  const imgPath = path.join(imgDir, imageFile);
  const mdDirCheck = path.join(process.cwd(), 'src', 'content', 'blog');
  const mdPathCheck = path.join(mdDirCheck, `${slug}.md`);

  if (fs.existsSync(mdPathCheck)) {
    throw new Error(`Colisão com artigo preexistente: ${mdPathCheck}`);
  }
  if (fs.existsSync(imgPath)) {
    throw new Error(`Colisão com imagem preexistente: ${imgPath}`);
  }

  if (product.imageUrl) {
    try {
      process.stdout.write('🖼️  Baixando imagem... ');
      await downloadImage(product.imageUrl, imgPath);
      console.log('✅');
    } catch (err) {
      console.warn('⚠️  Não foi possível baixar a imagem:', err.message);
      imageFile = 'placeholder.webp';
    }
  } else {
    console.warn('⚠️  Nenhuma imagem encontrada, usando placeholder.');
    imageFile = 'placeholder.webp';
  }

  if (imageFile === 'placeholder.webp') {
    throw new Error('Imagem real não disponível; publicação cancelada.');
  }

  // 3. Gera .md com IA
  console.log('🤖 Gerando conteúdo...');
  const md     = await generateMarkdown(product, imageFile, slug);
  const mdDir  = path.join(process.cwd(), 'src', 'content', 'blog');
  const mdPath = path.join(mdDir, `${slug}.md`);

  if (fs.existsSync(mdPath)) {
    throw new Error(`Colisão com artigo preexistente no destino: ${mdPath}`);
  }
  fs.writeFileSync(mdPath, md, 'utf8');
  console.log('📎  Post criado  :', mdPath);

  // 4. ✅ Arquivos salvos — git NÃO é executado aqui
  // Git add/commit/push é responsabilidade EXCLUSIVA do Workflow
  // (agente-posts.yml no GitHub Actions)
  console.log('\n✅  Arquivos gerados com sucesso:');
  console.log(`   📝 ${mdPath}`);
  console.log(`   🖼️  ${imgPath}`);
  console.log(`   🔗 Slug: ${slug}`);
  console.log(`\n📎  Commit será feito pelo Workflow CI.`);
  console.log(`🌍  URL: https://achadocerto.vip/blog/${slug}\n`);
}

const isCliEntry = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isCliEntry) {
  const managedByAgent = Boolean(process.env.AGENT_EXECUTION_ID);
  let directLock = null;

  if (!managedByAgent) {
    directLock = acquireLock();
    if (!directLock.acquired) {
      console.error(`⏭️  Execução bloqueada pelo lock: ${directLock.reason}`);
      process.exit(1);
    }
  }

  main()
    .catch(err => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => {
      if (directLock?.acquired) {
        releaseLock(directLock.executionId);
      }
    });
}
