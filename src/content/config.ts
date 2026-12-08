import { defineCollection, reference, z } from 'astro:content';

/**
 * Coleção Central de Produtos (Data Collection)
 * Arquivos individuais em JSON em `src/content/products/{id}.json`
 */
const products = defineCollection({
  type: 'data',
  schema: z.object({
    // ── Identidade do Produto
    id: z.string().optional(),
    officialName: z.string().min(2, 'Nome oficial obrigatório'),
    brand: z.string().min(1, 'Marca obrigatória'),
    model: z.string().optional(),
    category: z.enum(['beleza', 'saude', 'casa', 'tech', 'esportes', 'dicas']),
    subcategory: z.string().optional(),

    // ── Características Técnicas Comprovadas (apenas dados com fonte identificável)
    specs: z.record(z.string()).default({}),

    // ── Links de Afiliados por Marketplace (Registros Independentes)
    links: z.array(
      z.object({
        marketplace: z.enum(['amazon_br', 'mercadolivre', 'magalu', 'amazon_us', 'shopee']),
        rawUrl: z.string().url('A URL de afiliado deve ser válida'),
        affiliateTag: z.string().min(1, 'Tag de afiliado obrigatória'),
        trackingParams: z.record(z.string()).default({}),
        scope: z.enum(['product_canonical', 'campaign_specific', 'positional_variant']).default('product_canonical'),
        editorialPlacement: z.enum(['primary_hero', 'in_body_context', 'comparison_table', 'sticky_footer', 'any']).default('any'),
        verificationStatus: z.enum(['verified', 'unverified', 'broken', 'redirect_mismatch']).default('unverified'),
        httpStatus: z.number().int().optional(),
        finalUrl: z.string().url().optional(),
      })
    ).default([]),

    // ── Imagens e Mídia
    images: z.object({
      primary: z.string().min(1, 'Caminho da imagem principal obrigatório'),
      gallery: z.array(z.string()).default([]),
      origin: z.string().default('manual'),
      fetchedAt: z.string().optional(),
      licenseTerms: z.string().optional(),
      matchVerification: z.object({
        modelMatchConfirmed: z.boolean().default(false),
        colorVariantConfirmed: z.boolean().default(false),
        verifiedBy: z.string().optional(),
        verifiedAt: z.string().optional(),
      }).optional(),
      externalCandidate: z.object({
        imageUrl: z.string().url().optional(),
        itemId: z.string().optional(),
        shopId: z.string().optional(),
        origin: z.string().optional(),
        isSubstitute: z.boolean().default(false),
      }).optional(),
    }),

    // ── Fontes de Informação (Origem e Data)
    sources: z.array(
      z.object({
        name: z.string(),
        url: z.string().url().optional(),
        date: z.string().optional(),
      })
    ).default([]),

    // ── Estado Editorial e Comercial
    status: z.enum(['draft', 'unverified', 'active', 'deprecated']).default('draft'),

    // ── Verificações Separadas (sem pontuação genérica de confiança)
    verificationGates: z.object({
      identityConfirmed: z.boolean().default(false),
      linkHttpValid: z.boolean().default(false),
      imageIntegrityConfirmed: z.boolean().default(false),
      modelMatchConfirmed: z.boolean().default(false),
    }).default({}),

    // ── Histórico Mínimo de Verificação
    lastVerifiedAt: z.string().optional(),
    verifiedBy: z.string().optional(),
    notes: z.string().optional(),

    // ── Destaques Editoriais Canônicos
    editorialHighlights: z.object({
      shortPitch: z.string().optional(),
      targetAudience: z.string().optional(),
      pros: z.array(z.string()).default([]),
      cons: z.array(z.string()).default([]),
    }).optional(),
  }),
});

/**
 * Coleção de Artigos do Blog (Content Collection)
 * 100% retrocompatível com os 175 artigos existentes
 */
const blog = defineCollection({
  type: 'content',
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    date: z.date(),
    category: z.string().default('Blog'),
    image: z.string().optional(),
    tags: z.array(z.string()).default([]),
    draft: z.boolean().default(false),
    adsEnabled: z.boolean().optional(),

    // ── Campo Único: Associação ao Catálogo Central de Produtos
    products: z.array(reference('products')).default([]),

    // ── Campos de Monetização Legados (Preservação Integral)
    affiliateUrl: z.string().url().optional(),
    affiliateUrlEn: z.string().url().optional(),
    productImage: z.string().optional(),
    price: z.string().optional(),

    // ── Campos Legado (Posts antigos) — Não remover para evitar erros de build
    rating: z.number().min(1).max(5).optional(),
    pros: z.array(z.string()).optional(),
    cons: z.array(z.string()).optional(),
    brand: z.string().optional(),
    model: z.string().optional(),
    verdict: z.string().optional(),

    // ── Evidências dos três pilares
    pillar1Title: z.string().optional(),
    pillar1Evidence: z.string().optional(),
    pillar2Title: z.string().optional(),
    pillar2Evidence: z.string().optional(),
    pillar3Title: z.string().optional(),
    pillar3Evidence: z.string().optional(),
  }),
});

export const collections = { blog, products };
