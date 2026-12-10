#!/usr/bin/env node
/**
 * scripts/platform/sync-product.js
 * Orquestrador CLI de sincronizacao e rollback para produtos do catalogo central.
 * - Modo padrao (--dry-run): 100% offline (zero POST/GET/HEAD) e zero escrita.
 * - Consulta externa exige --allow-network --approve com killSwitch: false e governanca valida.
 * - Escrita exige --apply --approve --allow-network com killSwitch: false e governanca valida.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendAuditEntry, createOperationId } from './audit-log.js';
import {
  assertExecutionAllowed,
  loadGovernanceControl,
  parseControlFlags,
} from './control.js';
import {
  applyWithBackup,
  executeRollback,
  validateAuthorizedRepoPath,
} from './rollback.js';
import { loadEnvironment, safeLog } from './secrets.js';
import {
  checkShopeeImageAvailability,
  fetchShopeeProductOffer,
} from './adapters/shopee.adapter.js';

function parseNamedArg(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= argv.length) return null;
  return argv[idx + 1];
}

function extractShopeeIds(productData) {
  const shopeeLink = Array.isArray(productData?.links)
    ? productData.links.find((l) => l && l.marketplace === 'shopee')
    : null;
  if (!shopeeLink) return null;

  const itemId = shopeeLink.trackingParams?.itemId;
  const shopId = shopeeLink.trackingParams?.shopId;
  if (!itemId || !shopId) return null;

  return {
    itemId: String(itemId),
    shopId: String(shopId),
    preservedRawUrl: shopeeLink.rawUrl,
  };
}

/**
 * Executa sincronizacao (offline por padrao) ou rollback de produto sob governanca estrita.
 */
export async function runSyncProduct({
  argv = [],
  repoRoot = process.cwd(),
  controlPath,
  backupRoot,
  auditLogPath,
  auditAuthorizedDir,
  env: overrideEnv,
  fetchImpl = globalThis.fetch,
  circuitBreaker,
  actor,
} = {}) {
  const { env } = overrideEnv ? { env: overrideEnv } : loadEnvironment({ rootDir: repoRoot });
  const control = loadGovernanceControl({ repoRoot, controlPath });
  const flags = parseControlFlags(argv);
  const allowNetwork = argv.includes('--allow-network');
  const rollbackOpId = parseNamedArg(argv, '--rollback');

  if (rollbackOpId) {
    return executeRollback({
      repoRoot,
      backupRoot,
      operationId: rollbackOpId,
      control,
      mode: flags.mode,
      trigger: flags.trigger,
      explicitApproval: flags.explicitApproval,
      auditLogPath,
      auditAuthorizedDir,
      env,
      actor,
    });
  }

  const productId = parseNamedArg(argv, '--product');
  if (!productId || !/^[a-zA-Z0-9._-]+$/.test(productId)) {
    throw new Error('Parametro obrigatorio --product <id> invalido ou ausente.');
  }

  const productRel = `src/content/products/${productId}.json`;
  const { normalized, resolvedTarget } = validateAuthorizedRepoPath(productRel, repoRoot);
  if (!fs.existsSync(resolvedTarget)) {
    throw new Error(`Produto nao encontrado: "${normalized}"`);
  }

  const operationId = createOperationId('sync');

  const gate = assertExecutionAllowed({
    control,
    mode: flags.mode,
    trigger: flags.trigger,
    adapter: 'shopee',
    explicitApproval: flags.explicitApproval,
    env,
  });

  if (!gate.allowed) {
    appendAuditEntry(
      {
        operationId,
        actor,
        mode: flags.mode,
        action: 'SYNC_SHOPEE_PRODUCT',
        result: 'blocked',
        targetFile: normalized,
        error: gate.reason,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env }
    );
    return { ok: false, blocked: true, operationId, reason: gate.reason };
  }

  const currentProduct = JSON.parse(fs.readFileSync(resolvedTarget, 'utf8'));
  const shopeeIds = extractShopeeIds(currentProduct);
  if (!shopeeIds) {
    const errMsg = `Produto "${productId}" nao possui itemId/shopId Shopee cadastrados.`;
    appendAuditEntry(
      {
        operationId,
        actor,
        mode: flags.mode,
        action: 'SYNC_SHOPEE_PRODUCT',
        result: 'error',
        targetFile: normalized,
        error: errMsg,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env }
    );
    throw new Error(errMsg);
  }

  // Modo --dry-run sem --allow-network e estritamente offline (zero chamadas de rede)
  if (!allowNetwork) {
    if (gate.canWrite) {
      const reason = 'Operacao --apply exige --allow-network explicito para consultar a API.';
      appendAuditEntry(
        {
          operationId,
          actor,
          mode: flags.mode,
          action: 'SYNC_SHOPEE_PRODUCT',
          result: 'blocked',
          targetFile: normalized,
          error: reason,
        },
        { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env }
      );
      return { ok: false, blocked: true, operationId, reason };
    }

    const auditEntry = appendAuditEntry(
      {
        operationId,
        actor,
        mode: 'dry-run',
        action: 'SYNC_SHOPEE_PRODUCT_OFFLINE',
        result: 'simulated',
        targetFile: normalized,
        details: {
          offline: true,
          itemId: shopeeIds.itemId,
          shopId: shopeeIds.shopId,
          currentImage: currentProduct.images?.primary || null,
          preservedRawUrl: shopeeIds.preservedRawUrl,
        },
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env }
    );

    return {
      ok: true,
      simulated: true,
      offline: true,
      applied: false,
      operationId,
      itemId: shopeeIds.itemId,
      shopId: shopeeIds.shopId,
      previousImage: currentProduct.images?.primary || null,
      preservedRawUrl: shopeeIds.preservedRawUrl,
      auditEntry,
    };
  }

  // Consulta externa (--allow-network) exige aprovacao explicita, killSwitch: false e governanca valida
  const networkGate = assertExecutionAllowed({
    control,
    mode: 'apply',
    trigger: flags.trigger,
    adapter: 'shopee',
    explicitApproval: flags.explicitApproval,
    env,
  });

  if (!networkGate.allowed) {
    const reason = `Consulta externa (--allow-network) bloqueada: ${networkGate.reason}`;
    appendAuditEntry(
      {
        operationId,
        actor,
        mode: flags.mode,
        action: 'SYNC_SHOPEE_PRODUCT_NETWORK',
        result: 'blocked',
        targetFile: normalized,
        error: reason,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env }
    );
    return { ok: false, blocked: true, operationId, reason };
  }

  const offerRes = await fetchShopeeProductOffer({
    itemId: shopeeIds.itemId,
    shopId: shopeeIds.shopId,
    env,
    fetchImpl,
    circuitBreaker,
  });

  if (!offerRes.ok) {
    appendAuditEntry(
      {
        operationId,
        actor,
        mode: flags.mode,
        action: 'SYNC_SHOPEE_PRODUCT',
        result: 'error',
        targetFile: normalized,
        details: { itemId: shopeeIds.itemId, shopId: shopeeIds.shopId, status: offerRes.status },
        error: offerRes.error,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env }
    );
    return { ok: false, status: offerRes.status, operationId, error: offerRes.error };
  }

  const imgCheck = await checkShopeeImageAvailability(offerRes.offer.imageUrl, {
    fetchImpl,
    env,
  });
  if (!imgCheck.ok) {
    appendAuditEntry(
      {
        operationId,
        actor,
        mode: flags.mode,
        action: 'SYNC_SHOPEE_PRODUCT',
        result: 'error',
        targetFile: normalized,
        details: {
          itemId: shopeeIds.itemId,
          shopId: shopeeIds.shopId,
          imageHttpStatus: imgCheck.httpStatus,
        },
        error: imgCheck.reason,
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env }
    );
    return { ok: false, status: 'invalid_image', operationId, error: imgCheck.reason };
  }

  const previousImage = currentProduct.images?.primary || null;
  const nextImage = offerRes.offer.imageUrl;

  if (!gate.canWrite) {
    const auditEntry = appendAuditEntry(
      {
        operationId,
        actor,
        mode: 'dry-run',
        action: 'SYNC_SHOPEE_PRODUCT_NETWORK',
        result: 'simulated',
        targetFile: normalized,
        changes: [
          { field: 'images.primary', before: previousImage, after: nextImage },
        ],
        details: {
          offline: false,
          itemId: offerRes.offer.itemId,
          shopId: offerRes.offer.shopId,
          productName: offerRes.offer.productName,
          shopName: offerRes.offer.shopName,
          shopType: offerRes.offer.shopType,
          imageHttpStatus: imgCheck.httpStatus,
          preservedRawUrl: shopeeIds.preservedRawUrl,
          periodStartTime: offerRes.offer.periodStartTime,
          periodEndTime: offerRes.offer.periodEndTime,
        },
      },
      { repoRoot, authorizedDir: auditAuthorizedDir, logPath: auditLogPath, env }
    );

    return {
      ok: true,
      simulated: true,
      offline: false,
      applied: false,
      operationId,
      offer: offerRes.offer,
      imageHttpStatus: imgCheck.httpStatus,
      previousImage,
      nextImage,
      preservedRawUrl: shopeeIds.preservedRawUrl,
      auditEntry,
    };
  }

  const nowIso = new Date().toISOString();
  const tx = await applyWithBackup({
    repoRoot,
    backupRoot,
    operationId,
    action: 'SYNC_SHOPEE_PRODUCT',
    targetFiles: [normalized],
    control,
    mode: 'apply',
    trigger: flags.trigger,
    adapter: 'shopee',
    explicitApproval: flags.explicitApproval,
    auditLogPath,
    auditAuthorizedDir,
    env,
    actor,
    applyFn: () => {
      const updated = {
        ...currentProduct,
        images: {
          ...currentProduct.images,
          primary: nextImage,
          origin: 'shopee_affiliate_open_api',
          fetchedAt: nowIso,
          licenseTerms: 'shopee_affiliate_terms_1.3_1.4_2.2',
        },
        lastVerifiedAt: nowIso,
      };
      fs.writeFileSync(resolvedTarget, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
    },
    verifyFn: () => {
      const written = JSON.parse(fs.readFileSync(resolvedTarget, 'utf8'));
      const writtenShopee = written.links?.find((l) => l.marketplace === 'shopee');
      return (
        written.images?.primary === nextImage &&
        writtenShopee?.rawUrl === shopeeIds.preservedRawUrl
      );
    },
  });

  return {
    ok: true,
    simulated: false,
    offline: false,
    applied: tx.applied,
    operationId,
    offer: offerRes.offer,
    imageHttpStatus: imgCheck.httpStatus,
    previousImage,
    nextImage,
    preservedRawUrl: shopeeIds.preservedRawUrl,
    auditEntry: tx.auditEntry,
  };
}

const isCliEntry =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  runSyncProduct({ argv: process.argv.slice(2) })
    .then((res) => {
      safeLog('[sync-product]', res);
      if (res && res.ok === false) process.exitCode = 1;
    })
    .catch((err) => {
      safeLog('[sync-product:error]', err);
      process.exitCode = 1;
    });
}
