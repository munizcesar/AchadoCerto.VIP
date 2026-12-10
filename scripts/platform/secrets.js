/**
 * scripts/platform/secrets.js
 * Carregamento centralizado de credenciais e sanitizacao obrigatoria de segredos.
 * Suporta registro explicito de segredos gerados em runtime e chaves nao convencionais.
 */

import fs from 'node:fs';
import path from 'node:path';

const SENSITIVE_KEY_PATTERN =
  /secret|token|password|passwd|credential|signature|authorization|api[-_]?key|app[-_]?id|cookie/i;

const ADAPTER_REQUIRED_ENV = Object.freeze({
  shopee: ['SHOPEE_AFFILIATE_APP_ID', 'SHOPEE_AFFILIATE_SECRET'],
  amazon: ['AMAZON_AFFILIATE_TAG'],
  mercadolivre: [],
});

const RUNTIME_SECRETS = new Set();

/**
 * Registra explicitamente um segredo gerado em runtime para sanitizacao obrigatoria.
 */
export function registerRuntimeSecret(value) {
  if (typeof value === 'string' && value.trim().length >= 4) {
    RUNTIME_SECRETS.add(value);
  }
}

/**
 * Remove segredos registrados em runtime (uso em testes isolados).
 */
export function clearRuntimeSecrets() {
  RUNTIME_SECRETS.clear();
}

/**
 * Faz o parse de um arquivo .env sem sobrescrever variaveis ja definidas em targetEnv.
 */
export function parseEnvFile(filePath, targetEnv = {}) {
  if (!filePath || !fs.existsSync(filePath)) return {};
  const loaded = {};
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (targetEnv[key] === undefined) {
      loaded[key] = value;
    }
  }
  return loaded;
}

/**
 * Carrega variaveis de ambiente locais (.env, .env.local, backend/.env) sem expor valores.
 */
export function loadEnvironment({
  rootDir = process.cwd(),
  baseEnv = process.env,
  envFiles = ['.env', '.env.local', 'backend/.env'],
} = {}) {
  const merged = { ...baseEnv };
  const loadedFiles = [];

  for (const relFile of envFiles) {
    const fullPath = path.resolve(rootDir, relFile);
    if (!fs.existsSync(fullPath)) continue;
    const parsed = parseEnvFile(fullPath, merged);
    Object.assign(merged, parsed);
    loadedFiles.push(relFile);
  }

  return { env: merged, loadedFiles };
}

/**
 * Valida a presenca de credenciais necessarias para um adaptador sem retornar os valores em erros.
 */
export function getAdapterCredentials(adapterName, env = process.env) {
  const normalized = String(adapterName || '').trim().toLowerCase();
  const required = ADAPTER_REQUIRED_ENV[normalized];
  if (!required) {
    return {
      ok: false,
      adapter: normalized,
      missing: [],
      reason: `Adaptador desconhecido ou nao autorizado: "${normalized}"`,
    };
  }

  const missing = required.filter((key) => !env[key] || String(env[key]).trim() === '');
  if (missing.length > 0) {
    return {
      ok: false,
      adapter: normalized,
      missing,
      reason: `Credenciais ausentes para "${normalized}": ${missing.join(', ')}`,
    };
  }

  const credentials = {};
  for (const key of required) {
    credentials[key] = String(env[key]);
  }

  return {
    ok: true,
    adapter: normalized,
    missing: [],
    credentials,
  };
}

function collectKnownSecrets(env = process.env, extraSecrets = []) {
  const secrets = new Set(RUNTIME_SECRETS);
  for (const item of extraSecrets) {
    if (typeof item === 'string' && item.trim().length >= 4) {
      secrets.add(item);
    }
  }
  for (const [key, val] of Object.entries(env || {})) {
    if (
      typeof val === 'string' &&
      val.trim().length >= 4 &&
      SENSITIVE_KEY_PATTERN.test(key)
    ) {
      secrets.add(val);
    }
  }
  return Array.from(secrets).sort((a, b) => b.length - a.length);
}

/**
 * Remove ou mascara qualquer segredo de strings, objetos, arrays e excecoes antes de logar.
 */
export function redactSecrets(input, { env = process.env, extraSecrets = [] } = {}) {
  const knownSecrets = collectKnownSecrets(env, extraSecrets);

  function sanitizeString(str) {
    let out = str
      .replace(/(Authorization\s*:\s*)([^\r\n]+)/gi, '$1[REDACTED]')
      .replace(/(Credential=)([^,\s]+)/gi, '$1[REDACTED]')
      .replace(/(Signature=)([^,\s]+)/gi, '$1[REDACTED]')
      .replace(/\b(Bearer\s+)([A-Za-z0-9+/_=-]{4,})/gi, '$1[REDACTED]')
      .replace(/\bgsk_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');

    for (const secret of knownSecrets) {
      if (out.includes(secret)) {
        out = out.split(secret).join('[REDACTED]');
      }
    }
    return out;
  }

  function walk(value, seen = new WeakSet()) {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return sanitizeString(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;

    if (value instanceof Error) {
      const errObj = {
        name: value.name,
        message: sanitizeString(value.message || ''),
      };
      if (value.stack) {
        errObj.stack = sanitizeString(String(value.stack));
      }
      if (value.cause !== undefined) {
        errObj.cause = walk(value.cause, seen);
      }
      for (const [k, v] of Object.entries(value)) {
        errObj[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : walk(v, seen);
      }
      return errObj;
    }

    if (typeof value === 'object') {
      if (seen.has(value)) return '[CIRCULAR]';
      seen.add(value);
    }

    if (Array.isArray(value)) {
      return value.map((item) => walk(item, seen));
    }

    if (typeof value === 'object') {
      const clean = {};
      for (const [k, v] of Object.entries(value)) {
        clean[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : walk(v, seen);
      }
      return clean;
    }

    return '[UNSUPPORTED]';
  }

  return walk(input);
}

/**
 * Escreve em stdout apenas apos sanitizacao de segredos.
 */
export function safeLog(message, details, options = {}) {
  const cleanMsg = redactSecrets(String(message), options);
  if (details === undefined) {
    console.log(cleanMsg);
    return;
  }
  const cleanDetails = redactSecrets(details, options);
  console.log(cleanMsg, JSON.stringify(cleanDetails));
}
