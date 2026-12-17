/**
 * shopee-connector.js — Adaptador Operacional Shopee sobre o Contrato Comum
 * AchadoCerto.VIP — Etapa 4B.17
 *
 * Encapsula `scripts/shopee-service.js` e `scripts/agent/affiliate/link-builder.js`
 * para expor candidatos no formato independente do núcleo editorial.
 *
 * Regras:
 *  - Preserva `itemId` e `shopId` exclusivamente como identificadores Shopee.
 *  - Não presume que `shopId` indica loja oficial.
 *  - Não presume licença irrestrita para `imageUrl`.
 *  - Nunca solicita, armazena ou propaga preço ou comissão.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  fetchShopeeOffers,
  generateShopeeShortLink,
  normalizeShopeeProduct,
  isValidShopeeUrl,
  isValidShopeeImageUrl,
} from '../../shopee-service.js';
import { validateMarketplaceAffiliateUrl } from '../affiliate/link-builder.js';
import {
  buildArticleTrackingId,
  resolveMarketplaceTracking,
  validateTrackingId,
} from '../affiliate/link-tracker.js';
import { validateImageBinarySignature } from '../validators/image-validator.js';
import { convertToLightWebp } from '../media/webp-converter.js';
import { createEditorialProductCandidate } from './connector-contract.js';

export const SHOPEE_MARKETPLACE = 'shopee';

/**
 * Valida URLs de produto e afiliado exclusivamente pelas regras Shopee.
 * @param {{ originalUrl?: string | null, affiliateUrl?: string | null }} links
 * @returns {{ valid: boolean, affiliateValidation: object, originalValidation: object | null, error: string | null }}
 */
export function validateShopeeLinks(links = {}) {
  const affiliateValidation = validateMarketplaceAffiliateUrl(links.affiliateUrl || '', {
    marketplace: SHOPEE_MARKETPLACE,
  });

  let originalValidation = null;
  if (links.originalUrl) {
    originalValidation = validateMarketplaceAffiliateUrl(links.originalUrl, {
      marketplace: SHOPEE_MARKETPLACE,
    });
  }

  const valid = Boolean(
    affiliateValidation.valid &&
    (!links.originalUrl || (originalValidation && originalValidation.valid))
  );

  const error = !affiliateValidation.valid
    ? affiliateValidation.error
    : (links.originalUrl && originalValidation && !originalValidation.valid
      ? originalValidation.error
      : null);

  return {
    valid,
    affiliateValidation,
    originalValidation,
    error,
  };
}

/**
 * Normaliza um item bruto (ou já normalizado por `shopee-service.js`) para o
 * contrato editorial independente de marketplace.
 *
 * @param {object} rawOrNormalized
 * @param {{ queriedAt?: string }} [options]
 * @returns {object} EditorialProductCandidate
 */
export function normalizeShopeeItem(rawOrNormalized, options = {}) {
  const queriedAt = options.queriedAt || rawOrNormalized?.queriedAt || new Date().toISOString();

  // Se vier no formato bruto da GraphQL (`productName` / `offerLink`), normaliza antes
  const normalized = rawOrNormalized?.marketplace === SHOPEE_MARKETPLACE && rawOrNormalized?.itemId
    ? {
        ...rawOrNormalized,
        queriedAt: rawOrNormalized.queriedAt || queriedAt,
      }
    : normalizeShopeeProduct(rawOrNormalized, { queriedAt });

  const linkCheck = validateShopeeLinks({
    originalUrl: normalized.productLink,
    affiliateUrl: normalized.affiliateUrl,
  });

  const safeImageUrl = normalized.imageUrl && isValidShopeeImageUrl(normalized.imageUrl)
    ? normalized.imageUrl
    : null;

  const safeOriginalUrl = normalized.productLink && isValidShopeeUrl(normalized.productLink)
    ? normalized.productLink
    : null;

  return createEditorialProductCandidate({
    marketplace: SHOPEE_MARKETPLACE,
    externalIds: {
      primaryId: normalized.itemId,
      sellerId: normalized.shopId || null,
    },
    title: normalized.title,
    links: {
      originalUrl: safeOriginalUrl,
      affiliateUrl: normalized.affiliateUrl,
      validated: linkCheck.valid,
      validationError: linkCheck.error,
    },
    media: {
      imageUrl: safeImageUrl,
      origin: 'shopee_affiliate_api',
      licenseVerified: false,
      matchVerified: false,
    },
    provenance: {
      source: normalized.origin || 'shopee_affiliate_api',
      queriedAt: normalized.queriedAt,
    },
  });
}

/**
 * Busca candidatos por palavra-chave na Shopee com isolamento de falhas e deduplicação por `itemId`.
 *
 * @param {{ keyword: string, page?: number, limit?: number, listType?: number, sortType?: number }} query
 * @param {object} [options] - Injeção de `env`, `fetchFn`, `queriedAt`, etc. para testes offline
 */
export async function searchShopeeByKeyword(query = {}, options = {}) {
  const keyword = typeof query.keyword === 'string' ? query.keyword.trim() : '';
  if (!keyword) {
    return {
      marketplace: SHOPEE_MARKETPLACE,
      keyword: '',
      ok: false,
      error: 'Palavra-chave vazia para busca Shopee',
      candidates: [],
      rejectedRecords: [],
      queriedAt: options.queriedAt || new Date().toISOString(),
    };
  }

  const queriedAt = options.queriedAt || new Date().toISOString();

  try {
    const response = await fetchShopeeOffers(
      {
        keyword,
        page: query.page ?? 1,
        limit: query.limit ?? 10,
        listType: query.listType ?? 0,
        sortType: query.sortType ?? 2,
      },
      { ...options, queriedAt }
    );

    const seenIds = new Set();
    const candidates = [];
    const rejectedRecords = Array.isArray(response.rejected)
      ? response.rejected.map(r => ({
          primaryId: r?.itemId ? String(r.itemId) : null,
          reason: r?.reason || 'Registro Shopee inválido',
        }))
      : [];

    for (const item of response.items || []) {
      try {
        const candidate = normalizeShopeeItem(item, { queriedAt: response.queriedAt || queriedAt });
        if (seenIds.has(candidate.externalIds.primaryId)) {
          rejectedRecords.push({
            primaryId: candidate.externalIds.primaryId,
            reason: 'Duplicidade de itemId na mesma consulta',
          });
          continue;
        }
        seenIds.add(candidate.externalIds.primaryId);

        if (!candidate.links.validated) {
          rejectedRecords.push({
            primaryId: candidate.externalIds.primaryId,
            reason: candidate.links.validationError || 'Link Shopee inválido',
          });
          continue;
        }

        candidates.push(candidate);
      } catch (err) {
        rejectedRecords.push({
          primaryId: item?.itemId ? String(item.itemId) : null,
          reason: err.message,
        });
      }
    }

    return {
      marketplace: SHOPEE_MARKETPLACE,
      keyword,
      ok: true,
      error: null,
      pageInfo: response.pageInfo,
      candidates,
      rejectedRecords,
      queriedAt: response.queriedAt || queriedAt,
    };
  } catch (err) {
    return {
      marketplace: SHOPEE_MARKETPLACE,
      keyword,
      ok: false,
      error: err.message || 'Falha ao consultar conector Shopee',
      candidates: [],
      rejectedRecords: [],
      queriedAt,
    };
  }
}

/**
 * Gera link curto Shopee com Sub ID estruturado por artigo e registra na trilha de rastreabilidade.
 */
export async function generateTrackedShopeeLink(
  {
    itemId,
    shopId = null,
    productName,
    originalUrl,
    articleSlug,
    productRef = '',
    trackingId = null,
    operationId,
  } = {},
  options = {}
) {
  const resolvedTrackingId = trackingId
    ? validateTrackingId(trackingId)
    : buildArticleTrackingId({ articleSlug, productRef });

  const trackingSpec = resolveMarketplaceTracking(SHOPEE_MARKETPLACE, resolvedTrackingId);

  if (options.registry && typeof options.registry.requestLink === 'function') {
    options.registry.requestLink({
      marketplace: SHOPEE_MARKETPLACE,
      productId: String(itemId),
      shopId: shopId !== undefined && shopId !== null ? String(shopId) : null,
      productName,
      articleSlug,
      trackingId: resolvedTrackingId,
      trackingMechanism: trackingSpec.mechanism,
      originalUrl,
      operationId,
      requestedAt: options.requestedAt || options.generatedAt || new Date().toISOString(),
    });
  }

  const affiliateUrl = await generateShopeeShortLink(
    { originUrl: originalUrl, subIds: trackingSpec.payload.subIds },
    options
  );

  const entry = {
    marketplace: SHOPEE_MARKETPLACE,
    productId: String(itemId),
    shopId: shopId !== undefined && shopId !== null ? String(shopId) : null,
    productName,
    articleSlug,
    trackingId: resolvedTrackingId,
    trackingMechanism: trackingSpec.mechanism,
    trackingStructured: true,
    originalUrl,
    affiliateUrl,
    operationId,
    generatedAt: options.generatedAt || new Date().toISOString(),
    confirmationSource: 'shopee_affiliate_api_generateShortLink',
    limitations: 'API generateShortLink retorna apenas shortLink sem ecoar subIds; aceitação pelo marketplace depende de relatório oficial.',
  };

  if (options.registry && typeof options.registry.registerLink === 'function') {
    return options.registry.registerLink(entry);
  }
  return entry;
}

const ALLOWED_IMAGE_EXTS = new Set(['.webp', '.jpg', '.jpeg', '.png']);

function resolveSafeImageExtension(imageUrl, contentType = '') {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('image/webp')) return '.webp';
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return '.jpg';

  try {
    const ext = path.extname(new URL(imageUrl).pathname).toLowerCase();
    if (ALLOWED_IMAGE_EXTS.has(ext)) return ext;
  } catch {}
  return '.webp';
}

function sanitizeImageSlug(slug) {
  return String(slug || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * Baixa a imagem remota de um anúncio Shopee para `public/images/posts/` após validar
 * o host na allowlist Shopee e a assinatura binária real via `validateImageBinarySignature`.
 * Nunca grava arquivo inválido no destino final e nunca retorna a URL remota para uso no post.
 */
export async function downloadShopeeProductImage(
  { imageUrl, slug } = {},
  { rootDir = process.cwd(), fetchImpl = globalThis.fetch } = {}
) {
  if (!isValidShopeeImageUrl(imageUrl)) {
    return {
      ok: false,
      localPath: null,
      frontmatterPath: null,
      error: 'Host ou URL de imagem Shopee fora da allowlist permitida',
    };
  }

  const safeSlug = sanitizeImageSlug(slug);
  if (!safeSlug) {
    return {
      ok: false,
      localPath: null,
      frontmatterPath: null,
      error: 'Slug inválido para salvar imagem Shopee',
    };
  }

  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      localPath: null,
      frontmatterPath: null,
      error: 'Cliente fetch indisponível para download de imagem Shopee',
    };
  }

  let response;
  try {
    response = await fetchImpl(imageUrl.trim(), { redirect: 'error' });
  } catch (err) {
    return {
      ok: false,
      localPath: null,
      frontmatterPath: null,
      error: `Falha ao baixar imagem Shopee: ${err.message}`,
    };
  }

  if (!response || !response.ok) {
    return {
      ok: false,
      localPath: null,
      frontmatterPath: null,
      error: `Download de imagem Shopee retornou status ${response?.status ?? 'desconhecido'}`,
    };
  }

  const contentType = typeof response.headers?.get === 'function'
    ? (response.headers.get('content-type') || '')
    : '';
  const ext = resolveSafeImageExtension(imageUrl, contentType);
  const bytes = Buffer.from(await response.arrayBuffer());

  if (bytes.length === 0 || bytes.length > 10 * 1024 * 1024) {
    return {
      ok: false,
      localPath: null,
      frontmatterPath: null,
      error: `Tamanho inválido de imagem Shopee: ${bytes.length} bytes`,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-shopee-img-'));
  const tmpFile = path.join(tmpDir, `${safeSlug}${ext}`);

  try {
    fs.writeFileSync(tmpFile, bytes);
    const sig = validateImageBinarySignature(tmpFile, ext);
    if (!sig.valid) {
      return {
        ok: false,
        localPath: null,
        frontmatterPath: null,
        error: sig.reason || 'Assinatura binária inválida na imagem Shopee',
      };
    }

    let webpBuffer;
    try {
      webpBuffer = await convertToLightWebp(bytes);
    } catch (err) {
      return {
        ok: false,
        localPath: null,
        frontmatterPath: null,
        error: `Falha ao converter imagem Shopee para WebP: ${err.message}`,
      };
    }

    const postsImgDir = path.resolve(rootDir, 'public', 'images', 'posts');
    fs.mkdirSync(postsImgDir, { recursive: true });
    const destFile = path.resolve(postsImgDir, `${safeSlug}.webp`);
    if (!destFile.startsWith(`${postsImgDir}${path.sep}`)) {
      return {
        ok: false,
        localPath: null,
        frontmatterPath: null,
        error: 'Caminho de destino escapa do diretório permitido',
      };
    }

    fs.writeFileSync(destFile, webpBuffer);
    return {
      ok: true,
      localPath: destFile,
      frontmatterPath: `/images/posts/${safeSlug}.webp`,
      error: null,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Instância pronta do conector Shopee aderente ao contrato comum.
 */
export const shopeeConnector = {
  marketplace: SHOPEE_MARKETPLACE,
  searchByKeyword: searchShopeeByKeyword,
  validateLinks: validateShopeeLinks,
  normalizeItem: normalizeShopeeItem,
  generateTrackedLink: generateTrackedShopeeLink,
  downloadImage: downloadShopeeProductImage,
};

export default shopeeConnector;
