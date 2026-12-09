#!/usr/bin/env node
/**
 * shopee-service.js — Conector Isolado da Shopee Affiliate Open API (GraphQL)
 * AchadoCerto.VIP
 *
 * Responsabilidades:
 *   - Autenticação HMAC-SHA256 conforme documentação oficial Shopee Affiliate Open API
 *   - Consulta de ofertas via query `productOfferV2`
 *   - Geração de links curtos via mutation `generateShortLink` quando necessário
 *   - Normalização estrita sem solicitar, armazenar ou repassar preço ou comissão
 *   - Não baixa imagens automaticamente (apenas registra imageUrl de origem e data da consulta)
 */

import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

let envFilesLoaded = false;
function loadLocalEnvFilesIfNeeded() {
  if (envFilesLoaded) return;
  envFilesLoaded = true;
  for (const relPath of ['.env', 'backend/.env']) {
    const absPath = path.join(REPO_ROOT, relPath);
    if (fs.existsSync(absPath)) {
      dotenv.config({ path: absPath, quiet: true });
    }
  }
}

const DEFAULT_SHOPEE_API_URL = 'https://open-api.affiliate.shopee.com.br/graphql';
const DEFAULT_TIMEOUT_MS = 10000;

const ALLOWED_SHOPEE_API_HOSTS = new Set([
  'open-api.affiliate.shopee.com.br',
]);

const ALLOWED_SHOPEE_LINK_HOSTS = new Set([
  'shopee.com.br',
  'www.shopee.com.br',
  'shope.ee',
  's.shopee.com.br',
]);

const ALLOWED_SHOPEE_IMAGE_HOSTS = new Set([
  'cf.shopee.com.br',
  'down-br.img.susercontent.com',
  'img.susercontent.com',
]);

function hasForbiddenUrlParts(parsed) {
  return Boolean(parsed.username || parsed.password || parsed.port);
}

/**
 * Lê credenciais exclusivamente das variáveis de ambiente.
 * Nunca imprime ou inclui segredos em mensagens de erro.
 */
export function getShopeeConfig(env = process.env) {
  if (env === process.env && (!env.SHOPEE_APP_ID || !env.SHOPEE_APP_SECRET)) {
    loadLocalEnvFilesIfNeeded();
  }
  const appId = (env.SHOPEE_APP_ID || '').trim();
  const secret = (env.SHOPEE_APP_SECRET || '').trim();
  const endpoint = (env.SHOPEE_API_URL || DEFAULT_SHOPEE_API_URL).trim();

  if (!appId || !secret) {
    return { valid: false, error: 'Credenciais Shopee ausentes nas variáveis de ambiente' };
  }

  try {
    const parsed = new URL(endpoint);
    if (
      parsed.protocol !== 'https:' ||
      hasForbiddenUrlParts(parsed) ||
      !ALLOWED_SHOPEE_API_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      return { valid: false, error: `Endpoint Shopee não autorizado: ${parsed.hostname}` };
    }
  } catch {
    return { valid: false, error: 'URL do endpoint Shopee inválida' };
  }

  return { valid: true, appId, secret, endpoint };
}

/**
 * Gera assinatura SHA256 oficial da Shopee Affiliate Open API:
 * SHA256(AppId + Timestamp + Payload + Secret)
 */
export function buildShopeeSignature({ appId, secret, timestamp, payloadStr }) {
  if (!appId || !secret || timestamp === undefined || timestamp === null || typeof payloadStr !== 'string') {
    throw new Error('Parâmetros inválidos para assinatura Shopee');
  }
  const factor = `${appId}${timestamp}${payloadStr}${secret}`;
  return crypto.createHash('sha256').update(factor, 'utf8').digest('hex');
}

/**
 * Constrói o cabeçalho Authorization conforme especificação oficial.
 */
export function buildShopeeAuthHeader({ appId, secret, payloadStr, timestamp = Math.floor(Date.now() / 1000) }) {
  const signature = buildShopeeSignature({ appId, secret, timestamp, payloadStr });
  return `SHA256 Credential=${appId},Timestamp=${timestamp},Signature=${signature}`;
}

/**
 * Verifica se uma URL pertence aos domínios oficiais Shopee BR.
 * Rejeita credenciais embutidas, portas não padrão, protocolos não HTTPS e domínios falsificados.
 */
export function isValidShopeeUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') return false;
    if (hasForbiddenUrlParts(parsed)) return false;
    return ALLOWED_SHOPEE_LINK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Verifica se uma URL de imagem pertence aos hosts oficiais de mídia da Shopee,
 * sem confundir URLs de imagem com links de afiliado.
 */
export function isValidShopeeImageUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') return false;
    if (hasForbiddenUrlParts(parsed)) return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_SHOPEE_IMAGE_HOSTS.has(host) || host.endsWith('.susercontent.com');
  } catch {
    return false;
  }
}

/**
 * Transporte HTTPS padrão (não executa chamadas se um transport mock for injetado nos testes).
 */
function defaultHttpsPost(endpoint, payloadStr, headers, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(endpoint);
    const req = https.request({
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'POST',
      headers: {
        ...headers,
        'Content-Length': Buffer.byteLength(payloadStr, 'utf8'),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(Buffer.from(chunk)));
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });

    req.on('error', (err) => reject(new Error(`Falha de conexão Shopee: ${err.message}`)));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error(`Timeout na API Shopee após ${timeoutMs}ms`));
    });
    req.write(payloadStr);
    req.end();
  });
}

/**
 * Executa uma operação GraphQL autenticada na Shopee Affiliate Open API.
 */
export async function executeShopeeGraphQL(
  { query, variables = {} },
  { env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, transport = defaultHttpsPost, timestamp } = {}
) {
  const cfg = getShopeeConfig(env);
  if (!cfg.valid) {
    throw new Error(cfg.error);
  }

  const payloadStr = JSON.stringify({ query, variables });
  const ts = timestamp !== undefined ? timestamp : Math.floor(Date.now() / 1000);
  const authHeader = buildShopeeAuthHeader({
    appId: cfg.appId,
    secret: cfg.secret,
    payloadStr,
    timestamp: ts,
  });

  const res = await transport(
    cfg.endpoint,
    payloadStr,
    {
      'Content-Type': 'application/json',
      'Authorization': authHeader,
    },
    timeoutMs
  );

  if (!res || typeof res.status !== 'number') {
    throw new Error('Resposta HTTP inválida da API Shopee');
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error(`Erro de autenticação na API Shopee (HTTP ${res.status})`);
  }

  if (res.status !== 200) {
    throw new Error(`Erro HTTP ${res.status} na API Shopee`);
  }

  let parsed;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new Error('Resposta JSON malformada da API Shopee');
  }

  if (parsed && Array.isArray(parsed.errors) && parsed.errors.length > 0) {
    const firstMsg = parsed.errors[0]?.message || 'Erro GraphQL desconhecido';
    throw new Error(`Erro GraphQL Shopee: ${firstMsg}`);
  }

  if (!parsed || typeof parsed.data !== 'object' || parsed.data === null) {
    throw new Error('Payload GraphQL Shopee sem campo "data"');
  }

  return parsed.data;
}

/**
 * Normaliza um item retornado por `productOfferV2` para o pipeline editorial,
 * descartando explicitamente qualquer campo de preço ou comissão.
 */
export function normalizeShopeeProduct(node, { queriedAt = new Date().toISOString() } = {}) {
  if (!node || typeof node !== 'object') {
    throw new Error('Item Shopee inválido para normalização');
  }

  const rawItemId = node.itemId !== undefined && node.itemId !== null ? String(node.itemId).trim() : '';
  if (!rawItemId || !/^\d+$/.test(rawItemId)) {
    throw new Error('Produto Shopee sem itemId válido');
  }

  const title = typeof node.productName === 'string' ? node.productName.replace(/\s+/g, ' ').trim() : '';
  if (!title) {
    throw new Error(`Produto Shopee ${rawItemId} sem productName`);
  }

  const affiliateUrl = typeof node.offerLink === 'string' ? node.offerLink.trim() : '';
  if (!isValidShopeeUrl(affiliateUrl)) {
    throw new Error(`Produto Shopee ${rawItemId} sem link de afiliado válido`);
  }

  const productLink = typeof node.productLink === 'string' && isValidShopeeUrl(node.productLink)
    ? node.productLink.trim()
    : null;

  const imageUrl = typeof node.imageUrl === 'string' && isValidShopeeImageUrl(node.imageUrl)
    ? node.imageUrl.trim()
    : null;

  const shopId = node.shopId !== undefined && node.shopId !== null && String(node.shopId).trim()
    ? String(node.shopId).trim()
    : null;

  // Contrato estritamente não comercial: jamais incluir price, priceMin, priceMax ou commission*
  return {
    marketplace: 'shopee',
    itemId: rawItemId,
    shopId,
    title,
    productLink,
    affiliateUrl,
    imageUrl,
    origin: 'shopee_affiliate_api',
    queriedAt,
  };
}

/**
 * Gera link curto oficial de afiliado via mutation `generateShortLink`.
 */
export async function generateShopeeShortLink(
  { originUrl, subIds = [] },
  options = {}
) {
  if (!isValidShopeeUrl(originUrl)) {
    throw new Error('originUrl inválida para geração de shortLink Shopee');
  }

  const cleanSubIds = Array.isArray(subIds)
    ? subIds.map(s => String(s).trim()).filter(Boolean).slice(0, 5)
    : [];

  const query = `
    mutation GenerateShortLink($input: ShortLinkInput!) {
      generateShortLink(input: $input) {
        shortLink
      }
    }
  `;

  const data = await executeShopeeGraphQL(
    { query, variables: { input: { originUrl: originUrl.trim(), subIds: cleanSubIds } } },
    options
  );

  const shortLink = data?.generateShortLink?.shortLink?.trim() || '';
  if (!isValidShopeeUrl(shortLink)) {
    throw new Error('API Shopee não retornou shortLink válido');
  }

  return shortLink;
}

/**
 * Consulta ofertas na Shopee via query documentada `productOfferV2`,
 * solicitando exclusivamente campos não comerciais (sem preço ou comissão).
 */
export async function fetchShopeeOffers(
  { keyword = null, itemId = null, page = 1, limit = 10, listType = 0, sortType = 2 } = {},
  options = {}
) {
  const hasItemId = itemId !== null && itemId !== undefined;
  const varDecls = [
    ...(keyword ? ['$keyword: String'] : []),
    ...(hasItemId ? ['$itemId: Int64'] : []),
    '$page: Int',
    '$limit: Int',
    '$listType: Int',
    '$sortType: Int',
  ].join(', ');

  const argLines = [
    ...(keyword ? ['keyword: $keyword'] : []),
    ...(hasItemId ? ['itemId: $itemId'] : []),
    'page: $page',
    'limit: $limit',
    'listType: $listType',
    'sortType: $sortType',
  ].map(a => `        ${a}`).join('\n');

  const query = `
    query FetchProductOfferV2(${varDecls}) {
      productOfferV2(
${argLines}
      ) {
        pageInfo {
          page
          limit
          hasNextPage
        }
        nodes {
          itemId
          shopId
          productName
          productLink
          offerLink
          imageUrl
        }
      }
    }
  `;

  const variables = { page, limit, listType, sortType };
  if (keyword) variables.keyword = String(keyword).trim();
  if (hasItemId) variables.itemId = Number(itemId);

  const queriedAt = options.queriedAt || new Date().toISOString();
  const data = await executeShopeeGraphQL({ query, variables }, options);
  const nodes = data?.productOfferV2?.nodes;

  if (!Array.isArray(nodes) || nodes.length === 0) {
    return {
      pageInfo: data?.productOfferV2?.pageInfo || { page, limit, hasNextPage: false },
      items: [],
      rejected: [],
      queriedAt,
    };
  }

  const items = [];
  const rejected = [];

  for (const node of nodes) {
    try {
      let enrichedNode = node;
      if ((!node?.offerLink || !isValidShopeeUrl(node.offerLink)) && isValidShopeeUrl(node?.productLink) && options.autoShortLink) {
        const shortLink = await generateShopeeShortLink(
          { originUrl: node.productLink, subIds: options.subIds || [] },
          options
        );
        enrichedNode = { ...node, offerLink: shortLink };
      }
      items.push(normalizeShopeeProduct(enrichedNode, { queriedAt }));
    } catch (err) {
      rejected.push({
        itemId: node?.itemId !== undefined && node?.itemId !== null && String(node.itemId).trim()
          ? String(node.itemId).trim()
          : null,
        reason: err?.message || 'Registro Shopee inválido',
      });
    }
  }

  return {
    pageInfo: data?.productOfferV2?.pageInfo || { page, limit, hasNextPage: false },
    items,
    rejected,
    queriedAt,
  };
}
