#!/usr/bin/env node
/**
 * circuit-breaker.js — Circuit Breaker Pattern
 * AchadoCerto.VIP — Agente Autônomo
 *
 * Se Amazon, Groq ou Serper falharem repetidamente (threshold = 5),
 * interrompe chamadas temporariamente (reset = 5min).
 *
 * Estados: CLOSED (normal) → OPEN (falhando) → HALF_OPEN (testando) → CLOSED
 *
 * Evita bloqueios e desperdício de recursos em caso de falha sistêmica.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadConfig } from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname   = path.dirname(__filename);
const CB_FILE     = path.join(__dirname, 'circuit-breaker-state.json');

const DEFAULT_CONFIG = {
  failure_threshold: 5,
  reset_timeout_ms: 300000,
  half_open_max_requests: 1,
};

const SERVICES = ['amazon', 'groq', 'serper', 'rapidapi', 'shopee', 'network'];

function loadState(cbFile = CB_FILE) {
  try {
    if (fs.existsSync(cbFile)) {
      return JSON.parse(fs.readFileSync(cbFile, 'utf8'));
    }
  } catch (_) {}
  return {};
}

function saveState(state, cbFile = CB_FILE) {
  try {
    fs.mkdirSync(path.dirname(cbFile), { recursive: true });
    fs.writeFileSync(cbFile, JSON.stringify(state, null, 2));
  } catch (_) {}
}

/**
 * Cria um circuit breaker para um serviço.
 */
export function createCircuitBreaker(serviceName, options = {}) {
  const loadedCfg = loadConfig()?.circuit_breaker || DEFAULT_CONFIG;
  const config = {
    ...loadedCfg,
    ...(options.failureThreshold !== undefined ? { failure_threshold: options.failureThreshold } : {}),
    ...(options.resetTimeoutMs !== undefined ? { reset_timeout_ms: options.resetTimeoutMs } : {}),
    ...(options.halfOpenMaxRequests !== undefined ? { half_open_max_requests: options.halfOpenMaxRequests } : {}),
  };
  const cbFile = options.stateFile ? path.resolve(options.stateFile) : CB_FILE;
  const state = loadState(cbFile);
  const key = `cb_${serviceName}`;

  if (!state[key]) {
    state[key] = {
      state: 'CLOSED',
      failures: 0,
      halfOpenAttempts: 0,
      lastFailure: null,
      lastSuccess: null,
      openedAt: null,
    };
    saveState(state, cbFile);
  }

  const svc = state[key];
  if (typeof svc.halfOpenAttempts !== 'number') {
    svc.halfOpenAttempts = 0;
  }

  function persist() {
    saveState(state, cbFile);
  }

  function getState() {
    // Se OPEN e já passou reset_timeout, transiciona para HALF_OPEN
    if (svc.state === 'OPEN' && svc.openedAt !== null) {
      const elapsed = Date.now() - svc.openedAt;
      if (elapsed >= config.reset_timeout_ms) {
        svc.state = 'HALF_OPEN';
        svc.halfOpenAttempts = 0;
        persist();
      }
    }
    return svc.state;
  }

  return {
    /** Nome do serviço */
    name: serviceName,

    /** Estado atual: CLOSED | OPEN | HALF_OPEN */
    getState,

    /** Verifica se pode fazer requisição */
    canRequest: () => {
      const currentState = getState();
      if (currentState === 'CLOSED') return true;
      if (currentState === 'HALF_OPEN') {
        if (svc.halfOpenAttempts < config.half_open_max_requests) {
          svc.halfOpenAttempts++;
          persist();
          return true;
        }
        return false;
      }
      return false;
    },

    /** Registra sucesso — reseta contador */
    recordSuccess: () => {
      svc.state = 'CLOSED';
      svc.failures = 0;
      svc.halfOpenAttempts = 0;
      svc.lastSuccess = Date.now();
      svc.lastFailure = null;
      svc.openedAt = null;
      persist();
    },

    /** Registra falha — pode abrir ou reabrir o circuito */
    recordFailure: (error) => {
      const currentState = getState();
      svc.failures++;
      svc.lastFailure = Date.now();

      if (currentState === 'HALF_OPEN' || svc.failures >= config.failure_threshold) {
        const wasOpen = svc.state === 'OPEN';
        svc.state = 'OPEN';
        svc.openedAt = Date.now();
        svc.halfOpenAttempts = 0;
        if (!wasOpen) {
          console.log(`   ⚠️  Circuit Breaker ABERTO para "${serviceName}" após ${svc.failures} falhas consecutivas`);
        }
      }
      persist();
    },

    /** Reseta manualmente */
    reset: () => {
      svc.state = 'CLOSED';
      svc.failures = 0;
      svc.halfOpenAttempts = 0;
      svc.lastFailure = null;
      svc.lastSuccess = null;
      svc.openedAt = null;
      persist();
    },

    /** Estatísticas */
    getStats: () => ({
      service: serviceName,
      state: svc.state,
      failures: svc.failures,
      lastFailure: svc.lastFailure ? new Date(svc.lastFailure).toISOString() : null,
      lastSuccess: svc.lastSuccess ? new Date(svc.lastSuccess).toISOString() : null,
      openedAt: svc.openedAt ? new Date(svc.openedAt).toISOString() : null,
      threshold: config.failure_threshold,
      resetTimeout: config.reset_timeout_ms,
    }),
  };
}

/**
 * Factory: cria circuit breakers para todos os serviços.
 */
export function createAllCircuitBreakers() {
  const breakers = {};
  for (const svc of SERVICES) {
    breakers[svc] = createCircuitBreaker(svc);
  }
  return breakers;
}

/**
 * Reseta todos os circuit breakers.
 */
export function resetAllCircuitBreakers() {
  try {
    if (fs.existsSync(CB_FILE)) fs.unlinkSync(CB_FILE);
  } catch (_) {}
}

/**
 * Retorna status de todos os circuit breakers.
 */
export function getAllCircuitBreakerStates() {
  const state = loadState();
  const result = {};
  for (const key of Object.keys(state)) {
    const svcName = key.replace('cb_', '');
    result[svcName] = state[key];
  }
  return result;
}
