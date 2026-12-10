/**
 * scripts/platform/adapters/shopee.adapter.js
 * Adaptador de plataforma para Shopee Affiliate Open API.
 * Delega chamadas GraphQL e assinatura SHA256 para `scripts/shopee-service.js`,
 * preservando circuit-breaker, correspondencia exata itemId/shopId e checagem HEAD da imagem.
 */

import { createCircuitBreaker } from '../../agent/core/circuit-breaker.js';
import { fetchShopeeOffers } from '../../shopee-service.js';
import { getAdapterCredentials, redactSecrets, registerRuntimeSecret } from '../secrets.js';

/**
 * Valida rigorosamente um identificador como string composta apenas por digitos
 * positivos e dentro do limite Number.isSafeInteger.
 */
export function parseSafePositiveIntId(value, fieldName = 'id') {
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} deve ser uma string composta apenas por digitos.`);
  }
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`${fieldName} deve conter apenas digitos positivos sem espacos ou zeros a esquerda.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${fieldName} excede o limite de inteiro seguro (Number.isSafeInteger).`);
  }
  return value;
}

/**
 * Valida se uma URL e HTTPS valida.
 */
export function isValidHttpsUrl(url) {
  if (typeof url !== 'string' || url.trim() === '') return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Valida se a URL de imagem retornada pela API e HTTPS valida (sem baixar binario).
 */
export function isValidHttpsImageUrl(url) {
  return isValidHttpsUrl(url);
}

/**
 * Valida se productLink e HTTPS no dominio Shopee e corresponde exatamente a shopId e itemId.
 */
export function isMatchingShopeeProductLink(productLink, shopId, itemId) {
  if (!isValidHttpsUrl(productLink)) return false;
  try {
    const parsed = new URL(productLink.trim());
    const host = parsed.hostname.toLowerCase();
    const isShopeeDomain =
      host === 'shopee.com.br' ||
      host.endsWith('.shopee.com.br') ||
      host === 's.shopee.com.br';
    if (!isShopeeDomain) return false;

    const p = parsed.pathname;
    const sId = String(shopId);
    const iId = String(itemId);
    const hasSlashFormat = p.includes(`/${sId}/${iId}`);
    const hasDotFormat = new RegExp(`-i\\.${sId}\\.${iId}(?:$|/|\\?)`).test(p);
    return hasSlashFormat || hasDotFormat;
  } catch {
    return false;
  }
}

/**
 * Consulta oferta na Shopee Affiliate Open API delegando para `fetchShopeeOffers` (`scripts/shopee-service.js`),
 * respeitando circuit breaker e exigindo correspondencia exata de itemId, shopId, offerLink, productLink e imageUrl.
 */
export async function fetchShopeeProductOffer({
  itemId,
  shopId,
  env = process.env,
  fetchImpl = globalThis.fetch,
  circuitBreaker,
} = {}) {
  const creds = getAdapterCredentials('shopee', env);
  if (!creds.ok) {
    return { ok: false, status: 'missing_credentials', error: creds.reason };
  }

  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 'error', error: 'Implementacao fetch indisponivel.' };
  }

  const safeItemId = parseSafePositiveIntId(itemId, 'itemId');
  const safeShopId = parseSafePositiveIntId(shopId, 'shopId');

  const appId = creds.credentials.SHOPEE_APP_ID;
  const secret = creds.credentials.SHOPEE_APP_SECRET;
  const extraSecrets = [appId, secret];
  registerRuntimeSecret(appId);
  registerRuntimeSecret(secret);

  const cb = circuitBreaker || createCircuitBreaker('shopee');
  if (cb && typeof cb.canRequest === 'function' && !cb.canRequest()) {
    return { ok: false, status: 'circuit_open', error: 'Circuit breaker aberto para shopee.' };
  }

  const transport = async (endpoint, payloadStr, headers) => {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: payloadStr,
    });
    const body = typeof res.text === 'function'
      ? await res.text()
      : JSON.stringify(await res.json());
    return { status: res.status, body };
  };

  try {
    const response = await fetchShopeeOffers(
      { itemId: Number(safeItemId), page: 1, limit: 10 },
      { env, transport }
    );

    const items = Array.isArray(response?.items) ? response.items : [];
    const rejected = Array.isArray(response?.rejected) ? response.rejected : [];

    if (items.length === 0 && rejected.length === 0) {
      if (cb?.recordSuccess) cb.recordSuccess();
      return { ok: false, status: 'not_found', httpStatus: 200, error: 'Nenhum anuncio retornado.' };
    }

    // Exige correspondencia exata de itemId e shopId; nunca aceita outro produto como substituto
    const match = items.find(
      (n) =>
        n &&
        n.itemId !== undefined &&
        n.shopId !== undefined &&
        String(n.itemId) === safeItemId &&
        String(n.shopId) === safeShopId
    );

    if (!match) {
      if (cb?.recordSuccess) cb.recordSuccess();
      return {
        ok: false,
        status: 'id_mismatch',
        httpStatus: 200,
        error: `Nenhum node retornado corresponde exatamente a itemId=${safeItemId} e shopId=${safeShopId}.`,
      };
    }

    if (!isValidHttpsUrl(match.affiliateUrl)) {
      if (cb?.recordSuccess) cb.recordSuccess();
      return {
        ok: false,
        status: 'invalid_offer_link',
        httpStatus: 200,
        error: 'offerLink ausente, invalido ou nao HTTPS.',
      };
    }

    if (!isMatchingShopeeProductLink(match.productLink, safeShopId, safeItemId)) {
      if (cb?.recordSuccess) cb.recordSuccess();
      return {
        ok: false,
        status: 'product_link_mismatch',
        httpStatus: 200,
        error: 'productLink ausente, invalido ou divergente de shopId/itemId.',
      };
    }

    if (!isValidHttpsImageUrl(match.imageUrl)) {
      if (cb?.recordSuccess) cb.recordSuccess();
      return {
        ok: false,
        status: 'invalid_image_url',
        httpStatus: 200,
        error: 'imageUrl ausente, invalida ou nao HTTPS.',
      };
    }

    if (cb?.recordSuccess) cb.recordSuccess();

    return {
      ok: true,
      status: 'ok',
      httpStatus: 200,
      offer: {
        itemId: String(match.itemId),
        shopId: String(match.shopId),
        productName: match.title || '',
        shopName: '',
        shopType: null,
        imageUrl: match.imageUrl.trim(),
        offerLink: match.affiliateUrl.trim(),
        productLink: match.productLink.trim(),
        periodStartTime: null,
        periodEndTime: null,
      },
    };
  } catch (err) {
    if (cb?.recordFailure) cb.recordFailure();
    return {
      ok: false,
      status: 'network_error',
      error: redactSecrets(err, { env, extraSecrets }).message,
    };
  }
}

/**
 * Verifica disponibilidade HTTP da imageUrl via HEAD (sem baixar nem salvar arquivo local).
 */
export async function checkShopeeImageAvailability(
  imageUrl,
  { fetchImpl = globalThis.fetch, env = process.env, extraSecrets = [] } = {}
) {
  if (!isValidHttpsImageUrl(imageUrl)) {
    return { ok: false, httpStatus: null, reason: 'URL de imagem invalida ou nao HTTPS.' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, httpStatus: null, reason: 'Implementacao fetch indisponivel.' };
  }
  try {
    const res = await fetchImpl(imageUrl, { method: 'HEAD' });
    return {
      ok: res.ok,
      httpStatus: res.status,
      reason: res.ok ? null : `CDN retornou HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: null,
      reason: redactSecrets(err, { env, extraSecrets }).message,
    };
  }
}
