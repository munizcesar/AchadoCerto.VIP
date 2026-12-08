/**
 * AchadoCerto.VIP — Resolver de Precedência de Produtos e Afiliados (Defensivo)
 *
 * Precedência e Governança:
 * 1. Catálogo Central: Quando postData.products referencia produto com identidade confirmada,
 *    status 'active' e pelo menos um link comercial com verificationStatus 'verified'.
 * 2. Fallback Defensivo Legado: Quando o produto central referenciado NÃO está elegível
 *    (status 'unverified'/'draft', identidade não confirmada ou links quebrados/não verificados),
 *    mas o artigo ainda possui 'affiliateUrl' legado válido, PRESERVA o CTA legado original
 *    para não interromper a monetização do artigo durante a migração gradual.
 * 3. Legado Padrão: Quando o artigo não referencia produto central, mas possui 'affiliateUrl' válido.
 * 4. Informativo Não Verificado: Quando o produto central não está elegível e NÃO há link legado.
 * 5. Educativo: Quando não há produto central e não há 'affiliateUrl'.
 */

export interface ResolvedLink {
  marketplace: string;
  url: string;
  storeName: string;
  affiliateTag?: string;
  isPreferred?: boolean;
  editorialPlacement?: string;
}

export interface ResolvedCommerceState {
  mode: 'catalog' | 'legacy' | 'legacy_fallback' | 'unverified_info' | 'educational';
  singleProduct?: any;
  multipleProducts?: any[];
  links: ResolvedLink[];
  fallbackReason?: string;
  isFallback: boolean;
}

/**
 * Detecta o nome amigável da loja a partir da URL.
 */
export function detectStore(url?: string): string {
  if (!url) return 'Loja parceira';
  const urlLower = url.toLowerCase();
  if (urlLower.includes('mercadolivre.com') || urlLower.includes('meli.la')) return 'Mercado Livre';
  if (urlLower.includes('amazon.com')) return 'Amazon';
  if (urlLower.includes('magalu.com') || urlLower.includes('magazineluiza')) return 'Magalu';
  if (urlLower.includes('shopee.com') || urlLower.includes('shope.ee')) return 'Shopee';
  return 'Loja parceira';
}

/**
 * Valida se uma URL legada é estruturalmente válida (HTTP/HTTPS).
 */
export function isValidLegacyUrl(url?: string): boolean {
  if (!url || typeof url !== 'string' || url.trim() === '') return false;
  if (url !== url.trim()) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Cria o registro do link legado preservado sem alterações ou suposições.
 */
function createLegacyLink(url: string): ResolvedLink {
  const cleanUrl = url.trim();
  return {
    marketplace: 'legacy',
    url: cleanUrl,
    storeName: detectStore(cleanUrl),
  };
}

/**
 * Resolve o estado comercial do artigo de forma estritamente defensiva.
 */
export function resolveCommerceFromData(
  postData: {
    products?: any[];
    affiliateUrl?: string;
    affiliateUrlEn?: string;
    productImage?: string;
  },
  resolvedProducts: any[] = []
): ResolvedCommerceState {
  const hasLegacyUrl = isValidLegacyUrl(postData?.affiliateUrl);
  const hasProductReference = Boolean(postData?.products?.length);

  // ── 1. VERIFICAÇÃO DE PRODUTOS CENTRAIS
  if (hasProductReference || (resolvedProducts && resolvedProducts.length > 0)) {
    const validProducts = resolvedProducts.filter(p => p && p.data);

    // A referência foi declarada, mas não foi possível resolver um produto.
    if (validProducts.length === 0) {
      if (hasLegacyUrl) {
        return {
          mode: 'legacy_fallback',
          links: [createLegacyLink(postData.affiliateUrl!)],
          fallbackReason: 'unresolved_central_product',
          isFallback: true,
        };
      }
      return {
        mode: 'unverified_info',
        links: [],
        fallbackReason: 'unresolved_central_product',
        isFallback: false,
      };
    }

    // ── PRODUTO ÚNICO
    if (validProducts.length === 1) {
      const prod = validProducts[0];
      const prodData = prod.data;

      // Verificações essenciais de elegibilidade
      const isProductActive = prodData.status === 'active';
      const identityConfirmed = prodData.verificationGates?.identityConfirmed === true ||
                                prodData.verification?.gates?.identityConfirmed === true;

      // Filtra estritamente links com status 'verified' (descarta broken e unverified)
      const eligibleCentralLinks: ResolvedLink[] = (prodData.links || [])
        .filter((l: any) => l && l.verificationStatus === 'verified' && isValidLegacyUrl(l.rawUrl))
        .map((l: any) => ({
          marketplace: l.marketplace,
          url: l.rawUrl,
          storeName: detectStore(l.rawUrl),
          affiliateTag: l.affiliateTag,
          editorialPlacement: l.editorialPlacement || 'any',
        }));

      // Apenas libera dados centrais se produto for active, identidade confirmada E houver link verificado
      // (Nota: a pendência de imagem não invalida o link comercial se os gates comerciais forem cumpridos)
      if (isProductActive && identityConfirmed && eligibleCentralLinks.length > 0) {
        return {
          mode: 'catalog',
          singleProduct: prod,
          links: eligibleCentralLinks,
          isFallback: false,
        };
      }

      // ── MOTIVO DA NÃO ELEGIBILIDADE DO PRODUTO CENTRAL
      let failureReason = 'central_product_unverified';
      if (!identityConfirmed) {
        failureReason = 'central_identity_unconfirmed';
      } else if (!isProductActive) {
        failureReason = prodData.status === 'draft' ? 'central_product_draft' : 'central_product_unverified';
      } else if (eligibleCentralLinks.length === 0) {
        const hasBrokenLinks = (prodData.links || []).some((l: any) => l.verificationStatus === 'broken');
        const hasUnverifiedLinks = (prodData.links || []).some((l: any) => l.verificationStatus === 'unverified');
        if (hasBrokenLinks) failureReason = 'central_links_broken';
        else if (hasUnverifiedLinks) failureReason = 'central_links_unverified';
        else failureReason = 'no_eligible_central_links';
      }

      // ── FALLBACK DEFENSIVO DE TRANSIÇÃO (Cenário B, C, F)
      // Se o produto central não está elegível, mas o artigo tem link legado válido:
      // PRESERVA o CTA legado para garantir que a monetização do artigo não seja destruída.
      if (hasLegacyUrl) {
        return {
          mode: 'legacy_fallback',
          singleProduct: prod,
          links: [createLegacyLink(postData.affiliateUrl!)],
          fallbackReason: failureReason,
          isFallback: true,
        };
      }

      // Sem link legado e sem produto elegível: exibe apenas conteúdo informativo sem CTA
      return {
        mode: 'unverified_info',
        singleProduct: prod,
        links: [],
        fallbackReason: failureReason,
        isFallback: false,
      };
    }

    // ── MÚLTIPLOS PRODUTOS (Comparativos ou Listicles)
    if (validProducts.length > 1) {
      return {
        mode: 'catalog',
        multipleProducts: validProducts,
        links: [],
        isFallback: false,
      };
    }
  }

  // ── 2. LEGADO PADRÃO (Artigos sem produtos centrais associados)
  if (hasLegacyUrl) {
    return {
      mode: 'legacy',
      links: [createLegacyLink(postData.affiliateUrl!)],
      isFallback: false,
    };
  }

  // ── 3. EDUCATIVO / TOPO DE FUNIL (Sem produtos e sem afiliados)
  return {
    mode: 'educational',
    links: [],
    isFallback: false,
  };
}
