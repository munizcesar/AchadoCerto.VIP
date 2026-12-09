/**
 * trust-adapter.js — Adaptador Observacional Isolado do Núcleo de Confiança
 * AchadoCerto.VIP — Etapa 4B.23.2
 *
 * Responsabilidade:
 *  - Fornecer avaliação documental somente leitura para `opportunity-scorer.js` e `shadow-mode.js`.
 *  - Permanecer DESATIVADO por padrão e bloqueado incondicionalmente em CI e produção.
 *  - No caminho operacional, usar exclusivamente caminhos fixos de configuração confiável,
 *    rejeitando loaders/caminhos fornecidos por `options` ou `trustOptions`.
 *  - Validar caminhos contra travessia e symlinks em todos os segmentos.
 *  - Detectar recursivamente injeções de dados de confiança (incluindo ciclos e protótipos).
 *  - Nunca importar `recoverRollbackState` ou `signManifestWithPrivateKey`.
 */

import fs from 'fs';
import path from 'path';
import util from 'util';
import { fileURLToPath } from 'url';
import { verifyManifest } from './registry-verifier.js';
import { evaluateIsolatedTrust } from './trust-evaluator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_TRUST_ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_PUBLIC_KEYS_PATH = path.join(DEFAULT_TRUST_ROOT, 'config', 'trust-public-keys.json');
const DEFAULT_MANIFEST_PATH = path.join(DEFAULT_TRUST_ROOT, 'data', 'registry', 'trusted-sources.json');
const DEFAULT_ROLLBACK_STATE_PATH = path.join(DEFAULT_TRUST_ROOT, 'data', 'registry', 'rollback-state.json');

const FORBIDDEN_OPTION_OVERRIDES = [
  'trustConfigLoader',
  'trustManifestLoader',
  'trustPublicKeysPath',
  'trustManifestPath',
  'trustRollbackStatePath',
  'publicKeys',
  'manifest',
  'recoveryReference',
];

const FORBIDDEN_PAYLOAD_TRUST_KEYS = new Set([
  'publickeys',
  'manifest',
  'recoveryreference',
  'rollbackstate',
  'rollbackstatepath',
  'trustrollbackstatepath',
  'trustconfigloader',
  'trustmanifestloader',
  'trustpublickeyspath',
  'trustmanifestpath',
  'recoverrollbackstate',
  'signmanifestwithprivatekey',
  'signrecoveryreference',
]);

/**
 * Bloqueia incondicionalmente em CI, GitHub Actions e produção.
 * Desativado por padrão fora desses ambientes.
 */
export function isTrustEvaluationEnabled(options = {}) {
  if (process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true') {
    return false;
  }
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') {
    return false;
  }
  if (typeof options?.trustEvaluationEnabled === 'boolean') {
    return options.trustEvaluationEnabled;
  }
  const envFlag = String(process.env.EDITORIAL_TRUST_EVALUATION || '').trim().toLowerCase();
  const envCtx = String(process.env.EDITORIAL_SHADOW_CONTEXT || '').trim().toLowerCase();
  return (envFlag === 'true' || envFlag === '1') && envCtx === 'local_controlled';
}

function readTrustedJsonFileSafe(filePath, { authorizedRoot, fileSystem = fs, missingCode, invalidCode }) {
  if (!filePath || typeof filePath !== 'string' || filePath.includes('\0')) {
    return { ok: false, code: invalidCode, reason: 'Caminho de configuração inválido' };
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(filePath)) {
    return { ok: false, code: 'TRAVERSAL_BLOQUEADO', reason: `Tentativa de traversal bloqueada (${filePath})` };
  }

  const resolvedRoot = path.resolve(authorizedRoot);
  const resolvedFile = path.resolve(filePath);
  if (resolvedFile !== resolvedRoot && !resolvedFile.startsWith(resolvedRoot + path.sep)) {
    return {
      ok: false,
      code: 'FORA_DA_RAIZ_AUTORIZADA',
      reason: `Caminho fora da raiz autorizada (${resolvedFile})`,
    };
  }

  try {
    if (fileSystem.existsSync(resolvedRoot) && fileSystem.lstatSync(resolvedRoot).isSymbolicLink()) {
      return { ok: false, code: 'SYMLINK_BLOQUEADO', reason: `Raiz autorizada é symlink (${resolvedRoot})` };
    }

    const relParts = path.relative(resolvedRoot, resolvedFile).split(path.sep).filter(Boolean);
    let current = resolvedRoot;
    for (const part of relParts) {
      current = path.join(current, part);
      if (!fileSystem.existsSync(current)) {
        return { ok: false, code: missingCode, reason: `Arquivo ausente (${resolvedFile})` };
      }
      const st = fileSystem.lstatSync(current);
      if (st.isSymbolicLink()) {
        return { ok: false, code: 'SYMLINK_BLOQUEADO', reason: `Symlink bloqueado no caminho (${current})` };
      }
    }

    const pathStat = fileSystem.lstatSync(resolvedFile);
    if (!pathStat.isFile()) {
      return { ok: false, code: invalidCode, reason: `Alvo não é arquivo regular (${resolvedFile})` };
    }

    // Redução da janela TOCTOU: abre descritor único (com O_NOFOLLOW quando suportado)
    // e valida/lê diretamente pelo mesmo descritor via fstatSync + readFileSync(fd).
    // Limitação documentada: no Windows, O_NOFOLLOW pode ser 0 e diretórios intermediários
    // não têm trava de kernel contra substituição concorrente por administrador local.
    let fd = null;
    try {
      const openFlags = (fs.constants?.O_RDONLY ?? 0) | (fs.constants?.O_NOFOLLOW ?? 0);
      fd = typeof fileSystem.openSync === 'function'
        ? fileSystem.openSync(resolvedFile, openFlags)
        : null;

      if (fd !== null) {
        const fdStat = fileSystem.fstatSync(fd);
        if (!fdStat.isFile()) {
          return { ok: false, code: invalidCode, reason: `Descritor aberto não é arquivo regular (${resolvedFile})` };
        }
        const inoMismatch =
          Number.isFinite(pathStat.ino) &&
          Number.isFinite(fdStat.ino) &&
          pathStat.ino > 0 &&
          fdStat.ino > 0 &&
          (pathStat.ino !== fdStat.ino || pathStat.dev !== fdStat.dev);
        if (inoMismatch || pathStat.size !== fdStat.size) {
          return {
            ok: false,
            code: 'TOCTOU_ARQUIVO_ALTERADO',
            reason: `Identidade ou tamanho do arquivo alterado entre validação e abertura (${resolvedFile})`,
          };
        }

        const bytes = fileSystem.readFileSync(fd);
        const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8');
        if (buf.length !== fdStat.size) {
          return { ok: false, code: 'TOCTOU_ARQUIVO_ALTERADO', reason: `Tamanho alterado durante a leitura (${resolvedFile})` };
        }
        return { ok: true, data: JSON.parse(buf.toString('utf8')) };
      }

      const bytes = fileSystem.readFileSync(resolvedFile);
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8');
      if (buf.length !== pathStat.size) {
        return { ok: false, code: 'TOCTOU_ARQUIVO_ALTERADO', reason: `Tamanho alterado durante a leitura (${resolvedFile})` };
      }
      return { ok: true, data: JSON.parse(buf.toString('utf8')) };
    } finally {
      if (fd !== null && typeof fileSystem.closeSync === 'function') {
        try {
          fileSystem.closeSync(fd);
        } catch {
          // ignora erro de fechamento no cleanup
        }
      }
    }
  } catch (err) {
    return { ok: false, code: invalidCode, reason: `Erro ao ler configuração (${resolvedFile}): ${err.message}` };
  }
}

function loadTrustedPublicKeys({ publicKeysPath, authorizedRoot, fileSystem = fs }) {
  const read = readTrustedJsonFileSafe(publicKeysPath, {
    authorizedRoot,
    fileSystem,
    missingCode: 'PUBLIC_KEYS_MISSING',
    invalidCode: 'PUBLIC_KEYS_INVALID',
  });
  if (!read.ok) return read;

  const parsed = read.data;
  const keys = Array.isArray(parsed) ? parsed : parsed?.publicKeys;
  if (!Array.isArray(keys) || keys.length === 0) {
    return { ok: false, code: 'PUBLIC_KEYS_INVALID', reason: 'Nenhuma chave pública válida encontrada na configuração' };
  }
  return {
    ok: true,
    publicKeys: keys,
    revokedKeyIds: Array.isArray(parsed?.revokedKeyIds) ? parsed.revokedKeyIds : [],
  };
}

function loadSignedManifest({ manifestPath, authorizedRoot, fileSystem = fs }) {
  const read = readTrustedJsonFileSafe(manifestPath, {
    authorizedRoot,
    fileSystem,
    missingCode: 'MANIFEST_MISSING',
    invalidCode: 'MANIFEST_INVALID',
  });
  if (!read.ok) return read;

  if (!read.data || typeof read.data !== 'object' || Array.isArray(read.data)) {
    return { ok: false, code: 'MANIFEST_INVALID', reason: 'Manifesto inválido' };
  }
  return { ok: true, manifest: read.data };
}

/**
 * Busca recursivamente campos de injeção de confiança em objetos, arrays e protótipos,
 * sem executar getters e com proteção contra ciclos e profundidade excessiva.
 */
export function detectPayloadTrustInjection(root, maxDepth = 12) {
  const findings = [];
  const visited = new WeakSet();

  const inspectKey = (owner, key, pathPrefix) => {
    if (FORBIDDEN_PAYLOAD_TRUST_KEYS.has(String(key).toLowerCase())) {
      findings.push(`${pathPrefix}.${key}`);
      return null;
    }
    const desc = Object.getOwnPropertyDescriptor(owner, key);
    if (!desc) return null;
    if (typeof desc.get === 'function') {
      findings.push(`${pathPrefix}.${key}[getter_blocked]`);
      return null;
    }
    return desc.value;
  };

  const visit = (node, currentPath, depth) => {
    if (node === null || node === undefined || typeof node !== 'object') return;
    if (typeof util?.types?.isProxy === 'function' && util.types.isProxy(node)) {
      findings.push(`${currentPath}[proxy_blocked]`);
      return;
    }
    if (Buffer.isBuffer(node) || node instanceof Date) return;
    if (depth > maxDepth) {
      findings.push(`${currentPath}[max_depth_exceeded]`);
      return;
    }
    if (visited.has(node)) {
      findings.push(`${currentPath}[circular_reference]`);
      return;
    }
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        visit(node[i], `${currentPath}[${i}]`, depth + 1);
      }
      return;
    }

    for (const key of Object.keys(node)) {
      const val = inspectKey(node, key, currentPath);
      if (val && typeof val === 'object') {
        visit(val, `${currentPath}.${key}`, depth + 1);
      }
    }

    let proto = Object.getPrototypeOf(node);
    while (
      proto &&
      proto !== Object.prototype &&
      proto !== Array.prototype &&
      proto !== Buffer.prototype
    ) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (key === 'constructor') continue;
        const val = inspectKey(proto, key, `${currentPath}.__proto__`);
        if (val && typeof val === 'object') {
          visit(val, `${currentPath}.__proto__.${key}`, depth + 1);
        }
      }
      proto = Object.getPrototypeOf(proto);
    }
  };

  visit(root, 'payload', 0);
  return findings;
}

function unverifiedResult(code, reasons, overallStatus = 'UNVERIFIED') {
  return {
    enabled: true,
    observationalOnly: true,
    overallStatus,
    code,
    authenticity: false,
    issuerAuthenticated: false,
    humanReviewAuthenticated: false,
    reasons: Array.isArray(reasons) ? reasons : [String(reasons)],
    sourceResults: [],
  };
}

function runTrustEvaluationInternal(opportunity, options, config) {
  if (!isTrustEvaluationEnabled(options)) {
    return null;
  }

  try {
    const injectedFields = detectPayloadTrustInjection(opportunity);
    if (injectedFields.length > 0) {
      return unverifiedResult(
        'PAYLOAD_TRUST_INJECTION_BLOCKED',
        [`Campos ou estruturas de confiança injetados no payload bloqueados: ${injectedFields.join(', ')}`],
        'PAYLOAD_TRUST_INJECTION_BLOCKED'
      );
    }

    const keysRes = loadTrustedPublicKeys({
      publicKeysPath: config.publicKeysPath,
      authorizedRoot: config.authorizedRoot,
      fileSystem: config.fileSystem,
    });
    if (!keysRes.ok) {
      return unverifiedResult(keysRes.code, [keysRes.reason]);
    }

    const manifestRes = loadSignedManifest({
      manifestPath: config.manifestPath,
      authorizedRoot: config.authorizedRoot,
      fileSystem: config.fileSystem,
    });
    if (!manifestRes.ok) {
      return unverifiedResult(manifestRes.code, [manifestRes.reason]);
    }

    const manifestCheck = verifyManifest(manifestRes.manifest, {
      publicKeys: keysRes.publicKeys,
      rollbackStatePath: config.rollbackStatePath,
      revokedKeyIds: keysRes.revokedKeyIds,
    });
    if (!manifestCheck.valid) {
      return unverifiedResult(manifestCheck.code, manifestCheck.errors);
    }

    const sources = Array.isArray(opportunity?.sources) ? opportunity.sources : [];
    const sourceResults = [];
    const reasons = [];

    for (const src of sources) {
      if (!src?.trustDocument) {
        sourceResults.push({
          sourceId: src?.id || null,
          evaluated: false,
          code: 'NO_TRUST_DOCUMENT',
          authenticity: false,
        });
        continue;
      }

      const evalRes = evaluateIsolatedTrust({
        manifest: manifestRes.manifest,
        document: src.trustDocument,
        documentBytes: src.documentBytes ?? null,
        documentContent: src.trustDocumentContent ?? null,
        documentPages: src.trustDocumentPages ?? null,
        evidences: Array.isArray(src.trustEvidences) ? src.trustEvidences : [],
        claims: Array.isArray(src.trustClaims) ? src.trustClaims : [],
        targetModelOrNorm: src.documentModel || src.normId || null,
        publicKeys: keysRes.publicKeys,
        rollbackStatePath: config.rollbackStatePath,
        revokedKeyIds: keysRes.revokedKeyIds,
        referenceDate: options.referenceDate || new Date(),
      });

      sourceResults.push({
        sourceId: src?.id || null,
        evaluated: true,
        ok: evalRes.ok,
        code: evalRes.code,
        evidenceQuality: evalRes.decision.evidenceQuality,
        allowedStage: evalRes.decision.allowedStage,
        dimensions: {
          ...evalRes.decision.dimensions,
          authenticity: false,
          humanReviewAuthenticated: false,
        },
        authenticity: false,
        issuerAuthenticated: false,
        humanReviewAuthenticated: false,
        reasons: evalRes.reasons,
      });

      if (!evalRes.ok || evalRes.reasons.length > 0) {
        reasons.push(...evalRes.reasons);
      }
    }

    const evaluatedResults = sourceResults.filter(r => r.evaluated);
    const hasVerifiedDoc = evaluatedResults.some(r => r.ok && r.evidenceQuality === 'DOCUMENTAL_DISPONIVEL');
    const overallStatus = evaluatedResults.length === 0
      ? 'UNVERIFIED'
      : (hasVerifiedDoc && evaluatedResults.every(r => r.ok) ? 'DOCUMENTAL_DISPONIVEL' : 'UNVERIFIED_OR_PARTIAL');

    return {
      enabled: true,
      observationalOnly: true,
      manifestVersion: manifestCheck.manifestVersion,
      overallStatus,
      code: overallStatus === 'DOCUMENTAL_DISPONIVEL' ? 'TRUST_EVALUATED' : (evaluatedResults.find(r => !r.ok)?.code || 'UNVERIFIED'),
      authenticity: false,
      issuerAuthenticated: false,
      humanReviewAuthenticated: false,
      reasons,
      sourceResults,
    };
  } catch (err) {
    return unverifiedResult(
      'TRUST_EVALUATION_ERROR',
      [`Falha isolada no núcleo de confiança: ${err.message}`],
      'TRUST_EVALUATION_ERROR'
    );
  }
}

/**
 * Ponto de entrada operacional: usa exclusivamente caminhos fixos de configuração confiável
 * e rejeita qualquer tentativa de substituição via `options`.
 */
export function evaluateOpportunityTrust(opportunity, options = {}) {
  if (!isTrustEvaluationEnabled(options)) {
    return null;
  }

  const forbiddenOverrides = FORBIDDEN_OPTION_OVERRIDES.filter(
    k => options && Object.prototype.hasOwnProperty.call(options, k) && options[k] !== undefined
  );
  if (forbiddenOverrides.length > 0) {
    return unverifiedResult(
      'TRUST_CONFIG_OVERRIDE_BLOCKED',
      [`Substituição de configuração confiável bloqueada em options: ${forbiddenOverrides.join(', ')}`],
      'TRUST_CONFIG_OVERRIDE_BLOCKED'
    );
  }

  return runTrustEvaluationInternal(opportunity, options, {
    authorizedRoot: DEFAULT_TRUST_ROOT,
    publicKeysPath: DEFAULT_PUBLIC_KEYS_PATH,
    manifestPath: DEFAULT_MANIFEST_PATH,
    rollbackStatePath: DEFAULT_ROLLBACK_STATE_PATH,
    fileSystem: fs,
  });
}

/**
 * Fábrica explícita para testes automatizados com fixtures isoladas em diretório temporário.
 * Continua respeitando bloqueio de CI/produção, verificação de symlinks e detecção de injeção.
 */
export function createTrustAdapterForTest({
  authorizedRoot,
  publicKeysPath,
  manifestPath,
  rollbackStatePath,
  fileSystem = fs,
} = {}) {
  return {
    evaluateOpportunityTrust: (opportunity, options = {}) =>
      runTrustEvaluationInternal(opportunity, options, {
        authorizedRoot,
        publicKeysPath,
        manifestPath,
        rollbackStatePath,
        fileSystem,
      }),
  };
}
