/**
 * connector-contract.js — Contrato Comum de Conectores de Afiliados e Produto Editorial
 * AchadoCerto.VIP — Etapa 4B.17
 *
 * Define:
 *  1. Interface obrigatória de qualquer conector de marketplace.
 *  2. Formato interno de produto independente do marketplace.
 *  3. Separação explícita de proveniência (marketplace vs. vendedor vs. fabricante vs. não verificado).
 *  4. Bloqueio estrito de campos comerciais proibidos (preço, desconto, comissão).
 *
 * Como adicionar um novo conector no futuro:
 *  - Implementar um módulo com { marketplace, searchByKeyword, validateLinks, normalizeItem }.
 *  - Converter o retorno bruto da API/fonte via `createEditorialProductCandidate(...)`.
 *  - Registrar o conector no `connector-registry.js` sem alterar o núcleo editorial.
 */

const FORBIDDEN_COMMERCIAL_KEYS = new Set([
  'price',
  'priceMin',
  'priceMax',
  'priceOld',
  'discount',
  'commission',
  'commissionRate',
  'estimatedCommission',
]);

const ACCESSORY_PATTERNS = [
  // Núcleo de acessório/peça no início do título seguido de "para / compatível / reposição / avulsa"
  /^(?:cabo(?:\s+de\s+(?:for[çc]a|energia|alimenta[çc][aã]o))?|fio|tampa|v[áa]lvula|borracha|anel|guarni[çc][aã]o|veda[çc][aã]o|pe[çc]as?|refil|filtro|adaptador|carregador|capa|capinha|pel[ií]cula|suporte|bolsa|acess[oó]rios?)\b.*\b(?:para|compat[ií]vel|reposi[çc][aã]o|avuls[oa])\b/i,
  // Expressões inequívocas de peça/acessório avulso em qualquer posição
  /\b(?:cabo\s+de\s+(?:for[çc]a|energia|alimenta[çc][aã]o)\s+para|pe[çc]as?\s+de\s+reposi[çc][aã]o|reposi[çc][aã]o\s+para|tampa\s+(?:avulsa|de\s+reposi[çc][aã]o)|v[áa]lvula\s+(?:avulsa|de\s+reposi[çc][aã]o|de\s+press[aã]o\s+para)|anel\s+de\s+veda[çc][aã]o\s+para|borracha\s+de\s+veda[çc][aã]o\s+para|kit\s+(?:de\s+)?acess[oó]rios\s+para|componente\s+compat[ií]vel\s+com)\b/i,
  /\b(?:capa|capinha|pel[ií]cula)\s+(?:para|de|compat[ií]vel)\b/i,
  /\b(?:cabo|adaptador|carregador)\s+(?:para|compat[ií]vel|avulso|substitui[cç][aã]o)\b/i,
  /\b(?:anel\s+de\s+veda[cç][aã]o|borracha\s+de\s+veda[cç][aã]o)\b(?!.*\b(?:panela|cafeteira|liquidificador)\b.*\bcom\b)/i,
];

/**
 * Verifica se um objeto contém campos comerciais proibidos no modelo editorial.
 * @param {unknown} obj
 * @returns {string[]} Lista de chaves proibidas encontradas
 */
export function findForbiddenCommercialFields(obj) {
  if (!obj || typeof obj !== 'object') return [];
  const found = [];

  const visit = (node, prefix = '') => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${prefix}[${idx}]`));
      return;
    }
    for (const [key, val] of Object.entries(node)) {
      const pathKey = prefix ? `${prefix}.${key}` : key;
      if (FORBIDDEN_COMMERCIAL_KEYS.has(key)) {
        found.push(pathKey);
      }
      if (val && typeof val === 'object') {
        visit(val, pathKey);
      }
    }
  };

  visit(obj);
  return found;
}

/**
 * Valida que um conector implementa o contrato mínimo exigido pelo orquestrador.
 * @param {object} connector
 */
export function assertConnectorInterface(connector) {
  if (!connector || typeof connector !== 'object') {
    throw new Error('Conector inválido: objeto ausente');
  }
  if (!connector.marketplace || typeof connector.marketplace !== 'string') {
    throw new Error('Conector inválido: propriedade "marketplace" obrigatória');
  }
  const requiredMethods = ['searchByKeyword', 'validateLinks', 'normalizeItem'];
  for (const method of requiredMethods) {
    if (typeof connector[method] !== 'function') {
      throw new Error(`Conector "${connector.marketplace}" não implementa "${method}()"`);
    }
  }
  return true;
}

/**
 * Classifica deterministicamente se o título indica acessório/peça de reposição
 * em vez de um produto principal completo.
 * @param {string} title
 * @returns {{ isAccessoryOrPart: boolean, reason: string | null }}
 */
export function classifyProductVsAccessory(title) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle) {
    return { isAccessoryOrPart: false, reason: null };
  }
  for (const pattern of ACCESSORY_PATTERNS) {
    const match = cleanTitle.match(pattern);
    if (match) {
      return {
        isAccessoryOrPart: true,
        reason: `Termo de acessório/peça detectado: "${match[0]}"`,
      };
    }
  }
  return { isAccessoryOrPart: false, reason: null };
}

/**
 * Extrai indícios básicos de identidade (marca/modelo/variante) declarados no título
 * sem promovê-los a especificações oficiais do fabricante.
 * @param {string} title
 */
export function extractDeclaredIdentity(title) {
  const clean = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
  const voltageMatch = clean.match(/\b(127\s?V|220\s?V|110\s?V|bivolt)\b/i);
  const modelMatch = clean.match(/\b([A-Z]{1,4}-?\d{2,4}[A-Z0-9-]*)\b/);
  const capacityMatch = clean.match(/\b(\d+(?:[.,]\d+)?\s?(?:L|ml|W|BTU|kg))\b/i);

  return {
    declaredModel: modelMatch ? modelMatch[1] : null,
    declaredVoltage: voltageMatch ? voltageMatch[1].replace(/\s+/g, '') : null,
    declaredCapacityOrPower: capacityMatch ? capacityMatch[1].replace(/\s+/g, '') : null,
  };
}

/**
 * Constrói o contrato interno de produto editorial independente de marketplace.
 * Nunca armazena preço, desconto ou comissão.
 *
 * @param {object} params
 * @returns {object} EditorialProductCandidate
 */
export function createEditorialProductCandidate(params) {
  if (!params || typeof params !== 'object') {
    throw new Error('Dados inválidos para criar candidato editorial');
  }

  const marketplace = String(params.marketplace || '').trim().toLowerCase();
  const primaryId = params.externalIds?.primaryId ? String(params.externalIds.primaryId).trim() : '';
  const sellerId = params.externalIds?.sellerId ? String(params.externalIds.sellerId).trim() : null;
  const title = typeof params.title === 'string' ? params.title.replace(/\s+/g, ' ').trim() : '';

  if (!marketplace) throw new Error('Candidato editorial exige "marketplace"');
  if (!primaryId) throw new Error(`Candidato (${marketplace}) exige "externalIds.primaryId"`);
  if (!title) throw new Error(`Candidato (${marketplace}:${primaryId}) exige "title"`);

  const originalUrl = params.links?.originalUrl || null;
  const affiliateUrl = params.links?.affiliateUrl || null;
  const linkValidated = Boolean(params.links?.validated);
  const validationError = params.links?.validationError || null;

  const imageUrl = params.media?.imageUrl || null;
  const declaredIdentity = extractDeclaredIdentity(title);
  const accessoryCheck = classifyProductVsAccessory(title);

  const candidate = {
    candidateId: `${marketplace}:${primaryId}`,
    marketplace,
    externalIds: {
      primaryId,
      sellerId,
    },
    title,
    declaredIdentity,
    links: {
      originalUrl,
      affiliateUrl,
      validated: linkValidated,
      validationError,
    },
    media: {
      imageUrl,
      origin: params.media?.origin || `${marketplace}_api`,
      // Nunca presumir licença irrestrita ou correspondência visual sem checagem explícita
      licenseVerified: Boolean(params.media?.licenseVerified),
      matchVerified: Boolean(params.media?.matchVerified),
    },
    provenance: {
      marketplaceData: {
        source: params.provenance?.source || `${marketplace}_api`,
        queriedAt: params.provenance?.queriedAt || new Date().toISOString(),
      },
      sellerDeclared: {
        title,
        sellerId,
        isOfficialStoreVerified: false,
        ...declaredIdentity,
      },
      manufacturerSpecsVerified: false,
      unverifiedFields: [
        'official_store_status',
        'image_usage_license',
        'manufacturer_specifications',
      ],
    },
    editorialClassification: accessoryCheck,
  };

  const forbidden = findForbiddenCommercialFields(candidate);
  if (forbidden.length > 0) {
    throw new Error(`Campos comerciais proibidos detectados no candidato: ${forbidden.join(', ')}`);
  }

  return candidate;
}
