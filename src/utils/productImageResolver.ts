/**
 * AchadoCerto.VIP — Resolvedor Defensivo de Origem de Imagem de Produto e Editorial
 *
 * Prepara a arquitetura para exibição dinâmica de imagens retornadas pela
 * Shopee Affiliate Open API (productOfferV2) sem baixar, armazenar, editar,
 * recortar ou transformar arquivos de imagem.
 *
 * TRAVA OBRIGATÓRIA:
 * A exibição pública de imagens Shopee permanece DESATIVADA por padrão
 * (shopeePublicDisplayEnabled = false e affiliateMediaApproved = false)
 * até comprovação documental oficial da Mídia de Afiliado pela Shopee.
 */

export const FALLBACK_PRODUCT_IMAGE = '/images/placeholder-product.svg';
export const FALLBACK_EDITORIAL_IMAGE = '/images/og-previa.jpg';

export const ALLOWED_SHOPEE_IMAGE_DOMAINS = Object.freeze([
  'cf.shopee.com.br',
]);

export const ALLOWED_EDITORIAL_IMAGE_DOMAINS = Object.freeze([
  'achadocerto.vip',
  'www.achadocerto.vip',
]);

const UNSAFE_URL_CHAR_PATTERN = /[\s\x00-\x1f\x7f]/;

export interface ImagePublicationConfig {
  shopeePublicDisplayEnabled: boolean;
  affiliateMediaApproved: boolean;
  allowedShopeeDomains?: readonly string[];
}

export const DEFAULT_IMAGE_PUBLICATION_CONFIG: Readonly<ImagePublicationConfig> = Object.freeze({
  shopeePublicDisplayEnabled: false,
  affiliateMediaApproved: false,
  allowedShopeeDomains: ALLOWED_SHOPEE_IMAGE_DOMAINS,
});

export interface ShopeeImageCandidate {
  imageUrl?: string | null;
  itemId?: string | number | null;
  shopId?: string | number | null;
  origin?: string | null;
  isSubstitute?: boolean;
}

export interface ImageValidationChecks {
  httpsValid: boolean;
  domainAllowed: boolean;
  productMatchConfirmed: boolean;
  affiliateMediaApproved: boolean;
  shopeePublicDisplayEnabled: boolean;
}

export interface ResolvedProductImage {
  resolvedUrl: string;
  isFallback: boolean;
  publicationLocked: boolean;
  origin: string;
  reason: string;
  checks: ImageValidationChecks;
  checkedAt: string;
}

export interface ResolvedEditorialImage {
  resolvedUrl: string | null;
  isFallback: boolean;
  publicationLocked: boolean;
  origin: string;
  reason: string;
  checkedAt: string;
}

/**
 * Detecta espaços nas extremidades, espaços internos ou caracteres de controle em URLs/caminhos.
 */
export function hasUnsafeUrlCharacters(value: string): boolean {
  return value !== value.trim() || UNSAFE_URL_CHAR_PATTERN.test(value);
}

/**
 * Identifica se uma URL aponta para qualquer domínio associado à Shopee/CDN Shopee,
 * inclusive subdomínios não permitidos ou URLs manipuladas.
 */
export function isShopeeRelatedUrl(url?: string | null): boolean {
  if (typeof url !== 'string' || url === '' || hasUnsafeUrlCharacters(url)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'cf.shopee.com.br' ||
      host.endsWith('.shopee.com.br') ||
      host === 'shopee.com.br' ||
      host.endsWith('.shopee.com') ||
      host === 'shopee.com' ||
      host === 'shope.ee' ||
      host.endsWith('.susercontent.com') ||
      host === 'susercontent.com'
    );
  } catch {
    return false;
  }
}

/**
 * Valida se uma URL externa usa estritamente HTTPS, sem espaços, caracteres de controle
 * ou credenciais embutidas, e pertence exatamente a um domínio permitido.
 */
export function isAllowedExternalImageUrl(
  url?: string | null,
  allowedDomains: readonly string[] = ALLOWED_SHOPEE_IMAGE_DOMAINS
): { valid: boolean; httpsValid: boolean; domainAllowed: boolean; hostname: string | null } {
  if (typeof url !== 'string' || url === '' || hasUnsafeUrlCharacters(url)) {
    return { valid: false, httpsValid: false, domainAllowed: false, hostname: null };
  }

  try {
    const parsed = new URL(url);
    if (parsed.username !== '' || parsed.password !== '') {
      return { valid: false, httpsValid: parsed.protocol === 'https:', domainAllowed: false, hostname: null };
    }
    const httpsValid = parsed.protocol === 'https:';
    const hostname = parsed.hostname.toLowerCase();
    const normalizedAllowed = allowedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean);
    const domainAllowed = normalizedAllowed.includes(hostname);
    return {
      valid: httpsValid && domainAllowed,
      httpsValid,
      domainAllowed,
      hostname,
    };
  } catch {
    return { valid: false, httpsValid: false, domainAllowed: false, hostname: null };
  }
}

/**
 * Valida se um caminho local de imagem pertence ao próprio site (ex.: /images/...),
 * sem espaços, caracteres de controle ou path traversal.
 */
export function isLocalSafeImagePath(url?: string | null): boolean {
  if (typeof url !== 'string' || url === '' || hasUnsafeUrlCharacters(url)) return false;
  if (!url.startsWith('/') || url.startsWith('//')) return false;
  if (url.includes('..') || url.includes('\\')) return false;
  return true;
}

/**
 * Verifica correspondência exata entre itemId, shopId e o produto cadastrado,
 * rejeitando substitutos ou produtos semelhantes.
 */
export function validateShopeeProductMatch(
  productData: any,
  candidate?: ShopeeImageCandidate | null
): { matched: boolean; reason: string } {
  if (!productData || typeof productData !== 'object') {
    return { matched: false, reason: 'missing_product_data' };
  }
  if (!candidate || candidate.isSubstitute === true) {
    return { matched: false, reason: 'substitute_or_missing_candidate' };
  }

  const shopeeLink = Array.isArray(productData.links)
    ? productData.links.find((l: any) => l && l.marketplace === 'shopee')
    : null;
  const registeredItemId = shopeeLink?.trackingParams?.itemId;
  const registeredShopId = shopeeLink?.trackingParams?.shopId;

  if (!registeredItemId || !registeredShopId) {
    return { matched: false, reason: 'registered_shopee_ids_missing' };
  }
  if (candidate.itemId === undefined || candidate.itemId === null || candidate.shopId === undefined || candidate.shopId === null) {
    return { matched: false, reason: 'candidate_shopee_ids_missing' };
  }
  if (String(candidate.itemId) !== String(registeredItemId) || String(candidate.shopId) !== String(registeredShopId)) {
    return { matched: false, reason: 'shopee_ids_mismatch' };
  }

  const modelMatchConfirmed = productData.verificationGates?.modelMatchConfirmed === true;
  if (!modelMatchConfirmed) {
    return { matched: false, reason: 'model_match_unconfirmed' };
  }

  return { matched: true, reason: 'exact_product_match' };
}

function buildFallbackResult(
  origin: string,
  reason: string,
  publicationLocked: boolean,
  checks: ImageValidationChecks
): ResolvedProductImage {
  return {
    resolvedUrl: FALLBACK_PRODUCT_IMAGE,
    isFallback: true,
    publicationLocked,
    origin,
    reason,
    checks,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Resolve a URL de imagem exibível para um produto respeitando:
 * - trava obrigatória de publicação Shopee (desativada por padrão);
 * - validação estrita sem normalização silenciosa de espaços ou caracteres de controle;
 * - allowlist HTTPS estrita (restrita a cf.shopee.com.br);
 * - correspondência exata de itemId/shopId/modelo;
 * - fallback automático para /images/placeholder-product.svg.
 *
 * Nunca baixa, edita ou transforma imagens e nunca utiliza campos de preço ou offerLink.
 */
export function resolveProductImage(
  input: {
    productData?: any;
    rawImage?: string | null;
    shopeeCandidate?: ShopeeImageCandidate | null;
  } = {},
  publicationConfig: ImagePublicationConfig = DEFAULT_IMAGE_PUBLICATION_CONFIG
): ResolvedProductImage {
  const allowedDomains = publicationConfig.allowedShopeeDomains ?? ALLOWED_SHOPEE_IMAGE_DOMAINS;
  const shopeePublicDisplayEnabled = publicationConfig.shopeePublicDisplayEnabled === true;
  const affiliateMediaApproved = publicationConfig.affiliateMediaApproved === true;

  const productData = input.productData;
  const storedCandidate: ShopeeImageCandidate | null =
    input.shopeeCandidate ??
    productData?.images?.externalCandidate ??
    null;

  const rawProvided = input.rawImage !== undefined ? input.rawImage : productData?.images?.primary;
  if (typeof rawProvided === 'string' && rawProvided !== '' && hasUnsafeUrlCharacters(rawProvided)) {
    return buildFallbackResult(
      'malformed_input',
      'malformed_image_url',
      false,
      {
        httpsValid: false,
        domainAllowed: false,
        productMatchConfirmed: false,
        affiliateMediaApproved,
        shopeePublicDisplayEnabled,
      }
    );
  }

  const primaryRaw = typeof rawProvided === 'string' ? rawProvided : '';
  const candidateImageRaw = typeof storedCandidate?.imageUrl === 'string' ? storedCandidate.imageUrl : '';
  if (candidateImageRaw !== '' && hasUnsafeUrlCharacters(candidateImageRaw)) {
    return buildFallbackResult(
      'shopee_affiliate_open_api',
      'malformed_image_url',
      false,
      {
        httpsValid: false,
        domainAllowed: false,
        productMatchConfirmed: false,
        affiliateMediaApproved,
        shopeePublicDisplayEnabled,
      }
    );
  }

  const isExplicitShopeeOrigin =
    productData?.images?.origin === 'shopee_affiliate_open_api' ||
    storedCandidate?.origin === 'shopee_affiliate_open_api';

  const candidateUrl = candidateImageRaw || (primaryRaw.includes('://') ? primaryRaw : '');
  const urlCheck = isAllowedExternalImageUrl(candidateUrl, allowedDomains);

  // Caso 1: Origem Shopee ou URL associada à Shopee
  if (isExplicitShopeeOrigin || (candidateUrl && (urlCheck.domainAllowed || isShopeeRelatedUrl(candidateUrl)))) {
    const matchCheck = validateShopeeProductMatch(productData, storedCandidate ?? {
      imageUrl: candidateUrl,
      itemId: productData?.links?.find((l: any) => l?.marketplace === 'shopee')?.trackingParams?.itemId,
      shopId: productData?.links?.find((l: any) => l?.marketplace === 'shopee')?.trackingParams?.shopId,
      origin: 'shopee_affiliate_open_api',
    });

    const checks: ImageValidationChecks = {
      httpsValid: urlCheck.httpsValid,
      domainAllowed: urlCheck.domainAllowed,
      productMatchConfirmed: matchCheck.matched,
      affiliateMediaApproved,
      shopeePublicDisplayEnabled,
    };

    if (!shopeePublicDisplayEnabled || !affiliateMediaApproved) {
      return buildFallbackResult(
        'shopee_affiliate_open_api',
        !affiliateMediaApproved ? 'affiliate_media_not_verified' : 'shopee_public_display_locked',
        true,
        checks
      );
    }

    if (!urlCheck.valid) {
      return buildFallbackResult(
        'shopee_affiliate_open_api',
        'disallowed_image_domain_or_protocol',
        false,
        checks
      );
    }

    if (!matchCheck.matched) {
      return buildFallbackResult(
        'shopee_affiliate_open_api',
        matchCheck.reason,
        false,
        checks
      );
    }

    return {
      resolvedUrl: candidateUrl,
      isFallback: false,
      publicationLocked: false,
      origin: 'shopee_affiliate_open_api',
      reason: 'shopee_cdn_authorized_and_verified',
      checks,
      checkedAt: new Date().toISOString(),
    };
  }

  // Caso 2: Qualquer outra URL externa / protocolo não local (rejeitada neste resolvedor)
  if (primaryRaw.includes('://') || primaryRaw.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(primaryRaw)) {
    return buildFallbackResult(
      'external_untrusted',
      'untrusted_external_image_url',
      false,
      {
        httpsValid: primaryRaw.startsWith('https://'),
        domainAllowed: false,
        productMatchConfirmed: false,
        affiliateMediaApproved,
        shopeePublicDisplayEnabled,
      }
    );
  }

  // Caso 3: Asset local real (diferente do placeholder)
  if (isLocalSafeImagePath(primaryRaw) && primaryRaw !== FALLBACK_PRODUCT_IMAGE) {
    return {
      resolvedUrl: primaryRaw,
      isFallback: false,
      publicationLocked: false,
      origin: productData?.images?.origin || 'local_editorial_asset',
      reason: 'local_asset_verified',
      checks: {
        httpsValid: false,
        domainAllowed: false,
        productMatchConfirmed: productData?.verificationGates?.modelMatchConfirmed === true,
        affiliateMediaApproved,
        shopeePublicDisplayEnabled,
      },
      checkedAt: new Date().toISOString(),
    };
  }

  // Caso 4: Ausente, inválido ou placeholder explícito
  return buildFallbackResult(
    'placeholder_fallback',
    'image_missing_or_placeholder',
    false,
    {
      httpsValid: false,
      domainAllowed: false,
      productMatchConfirmed: false,
      affiliateMediaApproved,
      shopeePublicDisplayEnabled,
    }
  );
}

/**
 * Valida imagens editoriais e sociais (post.data.image, og:image, cards editoriais),
 * bloqueando qualquer URL Shopee enquanto a trava de publicação estiver ativa,
 * sem aplicar regras de itemId/shopId às imagens editoriais legítimas.
 */
export function resolveEditorialImage(
  rawImage?: string | null,
  options: {
    fallbackUrl?: string | null;
    publicationConfig?: ImagePublicationConfig;
    allowedEditorialDomains?: readonly string[];
  } = {}
): ResolvedEditorialImage {
  const fallbackUrl = options.fallbackUrl !== undefined ? options.fallbackUrl : FALLBACK_EDITORIAL_IMAGE;
  const config = options.publicationConfig ?? DEFAULT_IMAGE_PUBLICATION_CONFIG;
  const shopeeUnlocked =
    config.shopeePublicDisplayEnabled === true && config.affiliateMediaApproved === true;

  if (typeof rawImage !== 'string' || rawImage === '') {
    return {
      resolvedUrl: fallbackUrl,
      isFallback: true,
      publicationLocked: false,
      origin: 'editorial_fallback',
      reason: 'editorial_image_missing',
      checkedAt: new Date().toISOString(),
    };
  }

  if (hasUnsafeUrlCharacters(rawImage)) {
    return {
      resolvedUrl: fallbackUrl,
      isFallback: true,
      publicationLocked: false,
      origin: 'editorial_malformed',
      reason: 'malformed_editorial_image_url',
      checkedAt: new Date().toISOString(),
    };
  }

  // Bloqueia qualquer URL Shopee em campos editoriais enquanto a trava estiver ativa
  if (isShopeeRelatedUrl(rawImage)) {
    if (!shopeeUnlocked) {
      return {
        resolvedUrl: fallbackUrl,
        isFallback: true,
        publicationLocked: true,
        origin: 'shopee_blocked_in_editorial',
        reason: 'shopee_public_display_locked',
        checkedAt: new Date().toISOString(),
      };
    }

    const shopeeCheck = isAllowedExternalImageUrl(
      rawImage,
      config.allowedShopeeDomains ?? ALLOWED_SHOPEE_IMAGE_DOMAINS
    );
    if (!shopeeCheck.valid) {
      return {
        resolvedUrl: fallbackUrl,
        isFallback: true,
        publicationLocked: false,
        origin: 'shopee_invalid_in_editorial',
        reason: 'disallowed_image_domain_or_protocol',
        checkedAt: new Date().toISOString(),
      };
    }

    return {
      resolvedUrl: rawImage,
      isFallback: false,
      publicationLocked: false,
      origin: 'shopee_editorial_authorized',
      reason: 'shopee_cdn_authorized',
      checkedAt: new Date().toISOString(),
    };
  }

  // Caminhos locais editoriais legítimos
  if (isLocalSafeImagePath(rawImage)) {
    return {
      resolvedUrl: rawImage,
      isFallback: false,
      publicationLocked: false,
      origin: 'local_editorial_asset',
      reason: 'local_editorial_asset_verified',
      checkedAt: new Date().toISOString(),
    };
  }

  // URLs HTTPS editoriais/sociais explicitamente autorizadas (hostname exato na allowlist, sem credenciais)
  const editorialCheck = isAllowedExternalImageUrl(
    rawImage,
    options.allowedEditorialDomains ?? ALLOWED_EDITORIAL_IMAGE_DOMAINS
  );
  if (editorialCheck.valid) {
    return {
      resolvedUrl: rawImage,
      isFallback: false,
      publicationLocked: false,
      origin: 'external_editorial_https',
      reason: 'external_editorial_https_verified',
      checkedAt: new Date().toISOString(),
    };
  }

  return {
    resolvedUrl: fallbackUrl,
    isFallback: true,
    publicationLocked: false,
    origin: 'editorial_untrusted',
    reason: 'untrusted_editorial_image_url',
    checkedAt: new Date().toISOString(),
  };
}
