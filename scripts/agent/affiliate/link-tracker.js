/**
 * link-tracker.js — Núcleo Independente de Rastreabilidade e Comprovação de Links de Afiliado
 * AchadoCerto.VIP — Etapas 4B.30.12 e 4B.30.13 (Endurecido)
 *
 * Responsabilidades:
 *  - Gerar identificadores de origem estáveis por artigo (compatíveis com Sub IDs oficiais)
 *  - Persistir registros de forma durável (arquivo JSON atômico com lock exclusivo quando storagePath é informado)
 *  - Separar estritamente: solicitação, geração, aceitação pelo marketplace, validação de destino e atribuição oficial
 *  - Impedir autodeclaração de cliques/conversões pelo gerador e exposição de segredos/preços/comissões
 */

import fs from 'fs';
import path from 'path';
import { validateMarketplaceAffiliateUrl } from './link-builder.js';

export const LINK_VALIDATION_STATES = Object.freeze({
  LINK_SOLICITADO: 'LINK_SOLICITADO',
  LINK_GERADO: 'LINK_GERADO',
  RASTREAMENTO_ESTRUTURADO: 'RASTREAMENTO_ESTRUTURADO',
  RASTREAMENTO_ACEITO_MARKETPLACE: 'RASTREAMENTO_ACEITO_MARKETPLACE',
  LINK_VALIDADO: 'LINK_VALIDADO',
});

export const ATTRIBUTION_STATES = Object.freeze({
  ATRIBUICAO_NAO_VERIFICADA: 'ATRIBUICAO_NAO_VERIFICADA',
  CLIQUES_CONFIRMADOS: 'CLIQUES_CONFIRMADOS',
  CONVERSOES_CONFIRMADAS: 'CONVERSOES_CONFIRMADAS',
});

const FORBIDDEN_KEYS = new Set([
  'secret',
  'appSecret',
  'appId',
  'password',
  'token',
  'signature',
  'authorization',
  'apiKey',
  'price',
  'priceMin',
  'priceMax',
  'priceOld',
  'discount',
  'commission',
  'commissionRate',
  'estimatedCommission',
  'totalCommission',
  'sellerCommission',
]);

const FORBIDDEN_VALUE_PATTERNS = [
  /SHOPEE_APP_SECRET\s*=/i,
  /SHOPEE_APP_ID\s*=/i,
  /SHA256\s+Credential=/i,
  /Bearer\s+[A-Za-z0-9._-]+/i,
];

const NON_OFFICIAL_ATTRIBUTION_SOURCES = new Set([
  'affiliate_api_generation',
  'shopee_affiliate_api_generateShortLink',
  'generateShortLink',
  'link_generator',
  'self_declared',
  'manual_guess',
]);

function isValidHttpsUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    return true;
  } catch {
    return false;
  }
}

function validateUrlForMarketplace(url, marketplace, { requireAffiliateTag = false, expectedTag = undefined } = {}) {
  const mp = String(marketplace || '').toLowerCase();
  if (requireAffiliateTag && (mp === 'shopee' || mp === 'amazon_br' || mp === 'amazon')) {
    const res = validateMarketplaceAffiliateUrl(url, {
      marketplace: mp === 'amazon' ? 'amazon_br' : mp,
      ...(expectedTag ? { expectedTag } : {}),
    });
    if (!res.valid) {
      throw new Error(res.error || `URL de afiliado inválida para ${marketplace}`);
    }
    return url.trim();
  }
  if (!isValidHttpsUrl(url)) {
    throw new Error(`URL inválida (exige HTTPS sem credenciais ou porta): ${url}`);
  }
  return url.trim();
}

/**
 * Garante ausência de credenciais, tokens, assinaturas, preços ou comissões no objeto.
 */
export function assertNoSecretsOrCommercialValues(payload) {
  const visit = (node, pathKey = '') => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      for (const re of FORBIDDEN_VALUE_PATTERNS) {
        if (re.test(node)) {
          throw new Error(`Conteúdo sensível bloqueado no registro (${pathKey || 'string'})`);
        }
      }
      return;
    }
    if (typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${pathKey}[${idx}]`));
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const nextPath = pathKey ? `${pathKey}.${k}` : k;
      if (FORBIDDEN_KEYS.has(k)) {
        throw new Error(`Campo proibido no registro de rastreabilidade: ${nextPath}`);
      }
      visit(v, nextPath);
    }
  };
  visit(payload);
}

/**
 * Gera um identificador de origem estável e legível para rastreamento por artigo.
 */
export function buildArticleTrackingId({
  articleSlug,
  productRef = '',
  prefix = 'achadocerto',
  maxLength = 64,
} = {}) {
  const sanitizePart = (val) => String(val || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');

  const cleanPrefix = sanitizePart(prefix) || 'achadocerto';
  const cleanProd = sanitizePart(productRef);
  const cleanSlug = sanitizePart(articleSlug);

  if (!cleanSlug) {
    throw new Error('articleSlug obrigatório para gerar trackingId');
  }

  const parts = cleanProd ? [cleanPrefix, cleanProd, cleanSlug] : [cleanPrefix, cleanSlug];
  const combined = parts.join('_').slice(0, maxLength).replace(/_+$/g, '');
  validateTrackingId(combined);
  return combined;
}

/**
 * Valida que o trackingId não contém parâmetros arbitrários de URL ou caracteres inseguros.
 */
export function validateTrackingId(trackingId) {
  if (typeof trackingId !== 'string' || !trackingId.trim()) {
    throw new Error('trackingId obrigatório');
  }
  const clean = trackingId.trim();
  if (!/^[a-z0-9][a-z0-9_-]{2,63}$/i.test(clean)) {
    throw new Error(`trackingId inválido (permitido apenas [a-z0-9_-], 3-64 chars): ${clean}`);
  }
  return clean;
}

/**
 * Descreve o mecanismo oficial de rastreamento efetivamente verificado por marketplace.
 */
export function resolveMarketplaceTracking(marketplace, trackingId) {
  const cleanId = validateTrackingId(trackingId);
  const mp = String(marketplace || '').trim().toLowerCase();

  if (mp === 'shopee') {
    return {
      marketplace: 'shopee',
      supported: true,
      mechanism: 'subIds',
      payload: { subIds: [cleanId] },
      apiEchoesSubIds: false,
      notes: 'Sub ID enviado via generateShortLink (até 5 subIds); API retorna apenas shortLink sem ecoar subIds.',
    };
  }

  if (mp === 'amazon_br' || mp === 'amazon_us' || mp === 'amazon') {
    return {
      marketplace: mp,
      supported: false,
      mechanism: 'ascsubtag_unimplemented',
      payload: {},
      apiEchoesSubIds: false,
      notes: 'Parâmetro ascsubtag é documentado na Amazon Associates, mas não está implementado no conector atual.',
    };
  }

  if (mp === 'mercadolivre') {
    return {
      marketplace: 'mercadolivre',
      supported: false,
      mechanism: 'none_verified',
      payload: {},
      apiEchoesSubIds: false,
      notes: 'Sem mecanismo oficial de Sub ID verificado no conector atual; não inventar query params.',
    };
  }

  return {
    marketplace: mp || 'unknown',
    supported: false,
    mechanism: 'none_verified',
    payload: {},
    apiEchoesSubIds: false,
    notes: 'Marketplace sem mecanismo de rastreamento oficial mapeado.',
  };
}

/**
 * Verifica se há atribuição oficialmente comprovada (cliques ou conversões confirmados).
 * LINK_GERADO / LINK_VALIDADO isolados NUNCA retornam true.
 */
export function isAttributionProven(record) {
  if (!record || typeof record !== 'object') return false;
  return (
    (record.attributionState === ATTRIBUTION_STATES.CLIQUES_CONFIRMADOS ||
      record.attributionState === ATTRIBUTION_STATES.CONVERSOES_CONFIRMADAS) &&
    Boolean(record.attribution?.confirmedAt) &&
    Boolean(record.attribution?.source) &&
    !NON_OFFICIAL_ATTRIBUTION_SOURCES.has(record.attribution?.source)
  );
}

function readPersistedRecords(storagePath) {
  if (!storagePath || !fs.existsSync(storagePath)) {
    return new Map();
  }
  const raw = fs.readFileSync(storagePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Arquivo de registro corrompido (${storagePath}): ${err.message}`);
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.records;
  if (!Array.isArray(list)) {
    throw new Error(`Formato inválido no arquivo de registro (${storagePath})`);
  }
  const map = new Map();
  for (const item of list) {
    if (!item || typeof item !== 'object' || !item.operationId) {
      throw new Error(`Registro incompleto encontrado em ${storagePath}`);
    }
    map.set(item.operationId, structuredClone(item));
  }
  return map;
}

function writePersistedRecordsAtomic(storagePath, recordsMap) {
  const dir = path.dirname(storagePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${storagePath}.tmp.${process.pid}.${Date.now()}`;
  const payload = JSON.stringify(
    {
      schemaVersion: '1.0.0',
      updatedAt: new Date().toISOString(),
      records: Array.from(recordsMap.values()),
    },
    null,
    2
  );
  fs.writeFileSync(tmpPath, payload, 'utf8');
  fs.renameSync(tmpPath, storagePath);
}

function acquireLockSync(lockPath, { timeoutMs = 3000, staleMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
      fs.closeSync(fd);
      return () => {
        try { fs.unlinkSync(lockPath); } catch {}
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      if (Date.now() >= deadline) {
        throw new Error(`Timeout aguardando lock de escrita em ${lockPath}`);
      }
      const waitUntil = Date.now() + 20;
      while (Date.now() < waitUntil) {}
    }
  }
}

/**
 * Cria o registro interno de rastreabilidade independente de marketplace,
 * com histórico append-only, imutabilidade de affiliateUrl e persistência atômica opcional.
 */
export function createLinkRegistry(optionsOrInitial = {}) {
  const isArrayArg = Array.isArray(optionsOrInitial);
  const storagePath = isArrayArg ? null : (optionsOrInitial.storagePath || null);
  const initialRecords = isArrayArg ? optionsOrInitial : (optionsOrInitial.initialRecords || []);

  const memoryRecords = new Map();
  for (const rec of initialRecords) {
    if (rec?.operationId) {
      memoryRecords.set(rec.operationId, structuredClone(rec));
    }
  }

  if (storagePath && fs.existsSync(storagePath)) {
    const diskMap = readPersistedRecords(storagePath);
    for (const [k, v] of diskMap.entries()) {
      memoryRecords.set(k, v);
    }
  }

  function withLockedMutation(fn) {
    if (!storagePath) {
      return fn(memoryRecords);
    }
    const release = acquireLockSync(`${storagePath}.lock`);
    try {
      const diskMap = fs.existsSync(storagePath) ? readPersistedRecords(storagePath) : new Map();
      const result = fn(diskMap);
      writePersistedRecordsAtomic(storagePath, diskMap);
      memoryRecords.clear();
      for (const [k, v] of diskMap.entries()) {
        memoryRecords.set(k, structuredClone(v));
      }
      return result;
    } finally {
      release();
    }
  }

  function requestLink(entry) {
    if (!entry || typeof entry !== 'object') {
      throw new Error('Solicitação de link inválida');
    }
    assertNoSecretsOrCommercialValues(entry);

    const required = ['marketplace', 'productId', 'productName', 'articleSlug', 'trackingId', 'originalUrl', 'operationId'];
    for (const field of required) {
      if (!entry[field] || String(entry[field]).trim() === '') {
        throw new Error(`Campo obrigatório ausente na solicitação: ${field}`);
      }
    }

    return withLockedMutation((targetMap) => {
      const operationId = String(entry.operationId).trim();
      if (targetMap.has(operationId)) {
        throw new Error(`operationId já registrado (sobrescrita bloqueada): ${operationId}`);
      }
      const marketplace = String(entry.marketplace).trim().toLowerCase();
      const trackingId = validateTrackingId(entry.trackingId);
      const originalUrl = validateUrlForMarketplace(entry.originalUrl, marketplace, { requireAffiliateTag: false });
      const requestedAt = entry.requestedAt || new Date().toISOString();

      const record = {
        marketplace,
        productId: String(entry.productId).trim(),
        shopId: entry.shopId !== undefined && entry.shopId !== null && String(entry.shopId).trim()
          ? String(entry.shopId).trim()
          : null,
        productName: String(entry.productName).trim(),
        articleSlug: String(entry.articleSlug).trim(),
        trackingId,
        trackingMechanism: entry.trackingMechanism || resolveMarketplaceTracking(marketplace, trackingId).mechanism,
        originalUrl,
        affiliateUrl: null,
        generatedAt: null,
        operationId,
        validationState: LINK_VALIDATION_STATES.LINK_SOLICITADO,
        attributionState: ATTRIBUTION_STATES.ATRIBUICAO_NAO_VERIFICADA,
        confirmationSource: 'application_request',
        notes: entry.notes || '',
        limitations: 'Link solicitado; aguardando retorno da API.',
        attribution: { clicks: null, conversions: null, source: null, confirmedAt: null, orderIds: [] },
        history: [
          {
            at: requestedAt,
            action: 'REQUEST_LINK',
            validationState: LINK_VALIDATION_STATES.LINK_SOLICITADO,
            attributionState: ATTRIBUTION_STATES.ATRIBUICAO_NAO_VERIFICADA,
            source: 'application_request',
            note: `Solicitado com trackingId=${trackingId}`,
          },
        ],
      };

      targetMap.set(operationId, record);
      return structuredClone(record);
    });
  }

  function registerLink(entry) {
    if (!entry || typeof entry !== 'object') {
      throw new Error('Registro de link inválido');
    }
    assertNoSecretsOrCommercialValues(entry);

    const required = [
      'marketplace',
      'productId',
      'productName',
      'articleSlug',
      'trackingId',
      'originalUrl',
      'affiliateUrl',
      'operationId',
    ];
    for (const field of required) {
      if (!entry[field] || String(entry[field]).trim() === '') {
        throw new Error(`Campo obrigatório ausente no registro de link: ${field}`);
      }
    }

    return withLockedMutation((targetMap) => {
      const operationId = String(entry.operationId).trim();
      const existing = targetMap.get(operationId);
      if (existing && existing.affiliateUrl) {
        throw new Error(`operationId já registrado (sobrescrita bloqueada): ${operationId}`);
      }

      const marketplace = String(entry.marketplace).trim().toLowerCase();
      const trackingId = validateTrackingId(entry.trackingId);
      const originalUrl = validateUrlForMarketplace(entry.originalUrl, marketplace, { requireAffiliateTag: false });
      const affiliateUrl = validateUrlForMarketplace(entry.affiliateUrl, marketplace, {
        requireAffiliateTag: true,
        expectedTag: entry.affiliateTag || 'altivita-20',
      });
      const generatedAt = entry.generatedAt || new Date().toISOString();
      const trackingStructured = entry.trackingStructured === true;

      const validationState = trackingStructured
        ? LINK_VALIDATION_STATES.RASTREAMENTO_ESTRUTURADO
        : LINK_VALIDATION_STATES.LINK_GERADO;

      const historyEntry = {
        at: generatedAt,
        action: 'REGISTER_LINK',
        validationState,
        attributionState: ATTRIBUTION_STATES.ATRIBUICAO_NAO_VERIFICADA,
        source: entry.confirmationSource || 'affiliate_api_generation',
        note: trackingStructured
          ? `Link retornado pela API com Sub ID enviado pela aplicação (${trackingId}); aceitação pelo marketplace pendente`
          : 'Link gerado sem rastreamento estruturado confirmado',
      };

      const record = existing
        ? {
            ...existing,
            affiliateUrl,
            generatedAt,
            validationState,
            confirmationSource: entry.confirmationSource || 'affiliate_api_generation',
            notes: entry.notes || existing.notes,
            limitations: entry.limitations || 'API retornou shortLink; atribuição e aceitação do Sub ID aguardam confirmação oficial.',
            history: [...existing.history, historyEntry],
          }
        : {
            marketplace,
            productId: String(entry.productId).trim(),
            shopId: entry.shopId !== undefined && entry.shopId !== null && String(entry.shopId).trim()
              ? String(entry.shopId).trim()
              : null,
            productName: String(entry.productName).trim(),
            articleSlug: String(entry.articleSlug).trim(),
            trackingId,
            trackingMechanism: entry.trackingMechanism || resolveMarketplaceTracking(marketplace, trackingId).mechanism,
            originalUrl,
            affiliateUrl,
            generatedAt,
            operationId,
            validationState,
            attributionState: ATTRIBUTION_STATES.ATRIBUICAO_NAO_VERIFICADA,
            confirmationSource: entry.confirmationSource || 'affiliate_api_generation',
            notes: entry.notes || '',
            limitations: entry.limitations || 'Atribuição ainda não confirmada no painel oficial.',
            attribution: { clicks: null, conversions: null, source: null, confirmedAt: null, orderIds: [] },
            history: [historyEntry],
          };

      targetMap.set(operationId, record);
      return structuredClone(record);
    });
  }

  function markMarketplaceTrackingAccepted(operationId, { acceptanceSource, acceptedAt = new Date().toISOString(), notes = '' } = {}) {
    if (!acceptanceSource || NON_OFFICIAL_ATTRIBUTION_SOURCES.has(acceptanceSource.trim())) {
      throw new Error('acceptanceSource oficial obrigatório para confirmar aceitação de rastreamento');
    }
    return withLockedMutation((targetMap) => {
      const rec = targetMap.get(operationId);
      if (!rec) throw new Error(`Registro não encontrado: ${operationId}`);
      const prevState = rec.validationState;
      rec.validationState = LINK_VALIDATION_STATES.RASTREAMENTO_ACEITO_MARKETPLACE;
      rec.confirmationSource = acceptanceSource.trim();
      if (notes) rec.notes = notes;
      rec.history.push({
        at: acceptedAt,
        action: 'MARKETPLACE_TRACKING_ACCEPTED',
        fromValidationState: prevState,
        validationState: LINK_VALIDATION_STATES.RASTREAMENTO_ACEITO_MARKETPLACE,
        source: acceptanceSource.trim(),
        note: notes || `Rastreamento confirmado pelo marketplace via ${acceptanceSource.trim()}`,
      });
      return structuredClone(rec);
    });
  }

  function markLinkValidated(operationId, { confirmationSource, verifiedAt = new Date().toISOString(), finalUrl = null, notes = '' } = {}) {
    if (!confirmationSource) throw new Error('confirmationSource obrigatório para validar link');
    return withLockedMutation((targetMap) => {
      const rec = targetMap.get(operationId);
      if (!rec) throw new Error(`Registro não encontrado: ${operationId}`);
      if (finalUrl) {
        validateUrlForMarketplace(finalUrl, rec.marketplace, { requireAffiliateTag: false });
      }

      const prevState = rec.validationState;
      rec.validationState = LINK_VALIDATION_STATES.LINK_VALIDADO;
      rec.confirmationSource = confirmationSource;
      if (notes) rec.notes = notes;
      rec.history.push({
        at: verifiedAt,
        action: 'LINK_VALIDATED',
        fromValidationState: prevState,
        validationState: LINK_VALIDATION_STATES.LINK_VALIDADO,
        source: confirmationSource,
        note: finalUrl ? `Destino verificado: ${finalUrl}` : 'Destino e correspondência validados',
      });

      return structuredClone(rec);
    });
  }

  function recordOfficialClicks(operationId, { clicks, source, reportedAt = new Date().toISOString(), notes = '' } = {}) {
    if (typeof clicks !== 'number' || !Number.isInteger(clicks) || clicks < 0) {
      throw new Error('Contagem de cliques inválida (exige inteiro >= 0)');
    }
    if (!source || typeof source !== 'string' || !source.trim()) {
      throw new Error('Fonte oficial obrigatória para registrar cliques');
    }
    if (NON_OFFICIAL_ATTRIBUTION_SOURCES.has(source.trim())) {
      throw new Error(`Fonte não autorizada para comprovar cliques: ${source.trim()}`);
    }

    return withLockedMutation((targetMap) => {
      const rec = targetMap.get(operationId);
      if (!rec) throw new Error(`Registro não encontrado: ${operationId}`);

      const prevAttr = rec.attributionState;
      if (rec.attributionState !== ATTRIBUTION_STATES.CONVERSOES_CONFIRMADAS) {
        rec.attributionState = ATTRIBUTION_STATES.CLIQUES_CONFIRMADOS;
      }
      rec.attribution.clicks = clicks;
      rec.attribution.source = source.trim();
      rec.attribution.confirmedAt = reportedAt;
      rec.confirmationSource = source.trim();
      if (notes) rec.notes = notes;

      rec.history.push({
        at: reportedAt,
        action: 'RECORD_OFFICIAL_CLICKS',
        fromAttributionState: prevAttr,
        attributionState: rec.attributionState,
        source: source.trim(),
        clicks,
        note: notes || `Cliques confirmados via ${source.trim()}`,
      });

      return structuredClone(rec);
    });
  }

  function recordOfficialConversions(operationId, { conversions, source, reportedAt = new Date().toISOString(), orderIds = [], notes = '' } = {}) {
    if (typeof conversions !== 'number' || !Number.isInteger(conversions) || conversions < 0) {
      throw new Error('Contagem de conversões inválida (exige inteiro >= 0)');
    }
    if (!source || typeof source !== 'string' || !source.trim()) {
      throw new Error('Fonte oficial obrigatória para registrar conversões');
    }
    if (NON_OFFICIAL_ATTRIBUTION_SOURCES.has(source.trim())) {
      throw new Error(`Fonte não autorizada para comprovar conversões: ${source.trim()}`);
    }

    return withLockedMutation((targetMap) => {
      const rec = targetMap.get(operationId);
      if (!rec) throw new Error(`Registro não encontrado: ${operationId}`);

      const prevAttr = rec.attributionState;
      rec.attributionState = ATTRIBUTION_STATES.CONVERSOES_CONFIRMADAS;
      rec.attribution.conversions = conversions;
      rec.attribution.source = source.trim();
      rec.attribution.confirmedAt = reportedAt;
      if (Array.isArray(orderIds) && orderIds.length > 0) {
        rec.attribution.orderIds = Array.from(new Set([...rec.attribution.orderIds, ...orderIds.map(String)]));
      }
      rec.confirmationSource = source.trim();
      if (notes) rec.notes = notes;

      rec.history.push({
        at: reportedAt,
        action: 'RECORD_OFFICIAL_CONVERSIONS',
        fromAttributionState: prevAttr,
        attributionState: ATTRIBUTION_STATES.CONVERSOES_CONFIRMADAS,
        source: source.trim(),
        conversions,
        note: notes || `Conversões confirmadas via ${source.trim()}`,
      });

      return structuredClone(rec);
    });
  }

  function getRecord(operationId) {
    if (storagePath && fs.existsSync(storagePath)) {
      const diskMap = readPersistedRecords(storagePath);
      const rec = diskMap.get(operationId);
      return rec ? structuredClone(rec) : null;
    }
    const rec = memoryRecords.get(operationId);
    return rec ? structuredClone(rec) : null;
  }

  function listRecords() {
    if (storagePath && fs.existsSync(storagePath)) {
      return Array.from(readPersistedRecords(storagePath).values()).map(r => structuredClone(r));
    }
    return Array.from(memoryRecords.values()).map(r => structuredClone(r));
  }

  return {
    requestLink,
    registerLink,
    markMarketplaceTrackingAccepted,
    markLinkValidated,
    recordOfficialClicks,
    recordOfficialConversions,
    getRecord,
    listRecords,
  };
}
