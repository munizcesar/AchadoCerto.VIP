/**
 * scripts/platform/control.js
 * Controle operacional: modo --dry-run padrao, aprovacao explicita obrigatoria para --apply,
 * killSwitch absoluto e automationEnabled exclusivo para operacoes recorrentes/agendadas.
 */

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CONTROL_REL = 'data/registry/governance-control.json';

const ALLOWED_CONTROL_KEYS = new Set([
  'schemaVersion',
  'killSwitch',
  'automationEnabled',
  'defaultMode',
  'requireExplicitApprovalForApply',
  'pausedAdapters',
  'reason',
  'updatedAt',
]);

function failClosedControl(targetPath, reason) {
  return {
    valid: false,
    killSwitch: true,
    automationEnabled: false,
    defaultMode: 'dry-run',
    requireExplicitApprovalForApply: true,
    pausedAdapters: [],
    reason,
    path: targetPath,
  };
}

/**
 * Carrega e valida a configuracao de governanca em modo estritamente fail-closed.
 */
export function loadGovernanceControl({
  repoRoot = process.cwd(),
  controlPath,
} = {}) {
  const targetPath = controlPath
    ? path.resolve(controlPath)
    : path.resolve(repoRoot, DEFAULT_CONTROL_REL);

  if (!fs.existsSync(targetPath)) {
    return failClosedControl(targetPath, `Arquivo de controle ausente: ${targetPath}`);
  }

  try {
    const raw = fs.readFileSync(targetPath, 'utf8');
    const data = JSON.parse(raw);

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return failClosedControl(targetPath, 'Configuracao de governanca invalida: objeto esperado.');
    }

    for (const key of Object.keys(data)) {
      if (!ALLOWED_CONTROL_KEYS.has(key)) {
        return failClosedControl(targetPath, `Chave desconhecida na configuracao de governanca: "${key}".`);
      }
    }

    if (
      typeof data.killSwitch !== 'boolean' ||
      typeof data.automationEnabled !== 'boolean' ||
      data.defaultMode !== 'dry-run' ||
      data.requireExplicitApprovalForApply !== true ||
      !Array.isArray(data.pausedAdapters) ||
      data.pausedAdapters.some((a) => typeof a !== 'string' || a.trim() === '')
    ) {
      return failClosedControl(
        targetPath,
        'Configuracao de governanca invalida, incompleta ou com valores nao permitidos (fail-closed).'
      );
    }

    return {
      valid: true,
      killSwitch: data.killSwitch,
      automationEnabled: data.automationEnabled,
      defaultMode: 'dry-run',
      requireExplicitApprovalForApply: true,
      pausedAdapters: data.pausedAdapters.map((a) => a.trim().toLowerCase()),
      reason: data.reason || null,
      path: targetPath,
    };
  } catch (err) {
    return failClosedControl(targetPath, `Falha ao ler configuracao de governanca: ${err.message}`);
  }
}

/**
 * Interpreta flags de CLI garantindo --dry-run como padrao e rejeitando conflitos.
 */
export function parseControlFlags(argv = []) {
  const hasDryRun = argv.includes('--dry-run');
  const hasApply = argv.includes('--apply');
  const hasApprove = argv.includes('--approve');
  const hasScheduled = argv.includes('--scheduled');
  const hasManual = argv.includes('--manual');

  if (hasDryRun && hasApply) {
    throw new Error('Flags conflitantes: nao combine --dry-run com --apply.');
  }
  if (hasScheduled && hasManual) {
    throw new Error('Flags conflitantes: nao combine --scheduled com --manual.');
  }

  return {
    mode: hasApply ? 'apply' : 'dry-run',
    explicitApproval: hasApprove,
    trigger: hasScheduled ? 'scheduled' : 'manual',
  };
}

/**
 * Verifica se a operacao pode prosseguir respeitando configuracao valida,
 * killSwitch absoluto, automationEnabled para recorrencias, pausedAdapters e aprovacao explicita.
 */
export function assertExecutionAllowed({
  control,
  mode = 'dry-run',
  trigger = 'manual',
  adapter = null,
  explicitApproval = false,
  env = process.env,
} = {}) {
  if (!control || control.valid !== true) {
    return {
      allowed: false,
      canWrite: false,
      reason: control?.reason || 'Configuracao de governanca ausente ou invalida.',
    };
  }

  if (mode !== 'dry-run' && mode !== 'apply') {
    return {
      allowed: false,
      canWrite: false,
      reason: `Modo de execucao invalido: "${mode}".`,
    };
  }

  if (trigger !== 'manual' && trigger !== 'scheduled') {
    return {
      allowed: false,
      canWrite: false,
      reason: `Tipo de disparo invalido: "${trigger}".`,
    };
  }

  if (adapter && control.pausedAdapters.includes(String(adapter).trim().toLowerCase())) {
    return {
      allowed: false,
      canWrite: false,
      reason: `Adaptador "${adapter}" pausado na configuracao de governanca.`,
    };
  }

  const killSwitchEnv = String(env?.ACHADOCERTO_KILL_SWITCH || '').toLowerCase() === 'true';
  const killSwitchActive = killSwitchEnv || control.killSwitch === true;

  // Simulacao --dry-run sem escrita e permitida em operacao manual com configuracao valida
  if (mode === 'dry-run') {
    if (trigger === 'scheduled' && (killSwitchActive || control.automationEnabled !== true)) {
      return {
        allowed: false,
        canWrite: false,
        reason: killSwitchActive
          ? 'Kill-switch ativo: operacao agendada bloqueada.'
          : 'Automacao recorrente desabilitada (automationEnabled=false).',
      };
    }
    return {
      allowed: true,
      canWrite: false,
      reason: null,
    };
  }

  // Qualquer escrita (--apply) e bloqueada se kill-switch estiver ativo
  if (killSwitchActive) {
    return {
      allowed: false,
      canWrite: false,
      reason: killSwitchEnv
        ? 'Kill-switch ativo via ACHADOCERTO_KILL_SWITCH=true: escrita bloqueada.'
        : 'Kill-switch ativo em governance-control.json: escrita bloqueada.',
    };
  }

  // Automacao recorrente exige automationEnabled=true
  if (trigger === 'scheduled' && control.automationEnabled !== true) {
    return {
      allowed: false,
      canWrite: false,
      reason: 'Automacao recorrente bloqueada: automationEnabled=false.',
    };
  }

  // Escrita (--apply) exige sempre aprovacao explicita, independente do JSON
  if (explicitApproval !== true) {
    return {
      allowed: false,
      canWrite: false,
      reason: 'Operacao --apply bloqueada: aprovacao explicita obrigatoria (--approve / explicitApproval=true).',
    };
  }

  return {
    allowed: true,
    canWrite: true,
    reason: null,
  };
}
