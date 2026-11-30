// Model Registry + Configuration Manager: families, roles, presets, and
// config that is validated wherever it is read (stored values may be stale).
import type { Config, Family, PresetId, Role } from '../../types'

export const FAMILIES: readonly Family[] = ['fable', 'opus', 'sonnet', 'haiku']
export const ROLES: readonly Role[] = ['orchestrator', 'worker', 'naming']

export const LABEL: Record<Family, string> = {
  fable: 'Fable',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
}

export const ROLE_LABEL: Record<Role, string> = {
  orchestrator: 'Orchestrator',
  worker: 'Worker',
  naming: 'Naming',
}

// Every role can run on any model; fallback goes down this same order.
export const ROLE_OPTIONS: Record<Role, readonly Family[]> = {
  orchestrator: FAMILIES,
  worker: FAMILIES,
  naming: FAMILIES,
}

export const FALLBACK = ROLE_OPTIONS

export const PRESETS: Record<'economy' | 'balanced' | 'advanced' | 'max-quality', Record<Role, Family>> = {
  economy: { orchestrator: 'opus', worker: 'haiku', naming: 'haiku' },
  balanced: { orchestrator: 'opus', worker: 'sonnet', naming: 'haiku' },
  advanced: { orchestrator: 'fable', worker: 'sonnet', naming: 'haiku' },
  'max-quality': { orchestrator: 'fable', worker: 'opus', naming: 'sonnet' },
}

export const PRESET_LABEL: Record<PresetId, string> = {
  economy: 'Economy',
  balanced: 'Balanced',
  advanced: 'Advanced',
  'max-quality': 'Maximum Quality',
  custom: 'Custom',
  standard: 'Standard Claude',
}

export const PRESET_IDS: readonly PresetId[] = ['economy', 'balanced', 'advanced', 'max-quality', 'custom', 'standard']

/** The family a model id or alias belongs to; no version is assumed. */
export const familyOf = (id: string | undefined): Family | undefined =>
  FAMILIES.find(f => id?.toLowerCase().includes(f))

export const DEFAULTS: Config = {
  preset: 'balanced',
  roles: { ...PRESETS.balanced },
  billing: 'subscription-only',
  strategy: 'balanced',
  autoFallback: false,
  approvedFallbacks: [],
  spendLimitUsd: 0,
  maxParallel: 4,
  maxDepth: 1,
  namingMode: 'model',
  showIndicator: true,
}

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback

const num = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback

/** Reads a config from any source (userConfig options, a stored override), dropping what is invalid. */
export function normalize(raw: unknown, base: Config = DEFAULTS): Config {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const roles = (r.roles && typeof r.roles === 'object' ? r.roles : r) as Record<string, unknown>
  const preset = pick(r.preset, PRESET_IDS, base.preset)
  const custom: Record<Role, Family> = {
    orchestrator: pick(roles.orchestrator, ROLE_OPTIONS.orchestrator, base.roles.orchestrator),
    worker: pick(roles.worker, ROLE_OPTIONS.worker, base.roles.worker),
    naming: pick(roles.naming, ROLE_OPTIONS.naming, base.roles.naming),
  }
  return {
    preset,
    roles: preset in PRESETS ? { ...PRESETS[preset as keyof typeof PRESETS] } : custom,
    billing: pick(r.billing ?? r.billingPolicy, ['subscription-only', 'ask', 'allow-paid'] as const, base.billing),
    strategy: pick(r.strategy, ['conservative', 'balanced', 'aggressive', 'adaptive'] as const, base.strategy),
    autoFallback: typeof r.autoFallback === 'boolean' ? r.autoFallback : base.autoFallback,
    approvedFallbacks: Array.isArray(r.approvedFallbacks)
      ? FAMILIES.filter(f => (r.approvedFallbacks as unknown[]).includes(f))
      : base.approvedFallbacks,
    spendLimitUsd: num(r.spendLimitUsd, base.spendLimitUsd, 0, 1e6),
    maxParallel: Math.round(num(r.maxParallel ?? r.maxParallelWorkers, base.maxParallel, 1, 16)),
    maxDepth: Math.round(num(r.maxDepth, base.maxDepth, 1, 3)),
    namingMode: pick(r.namingMode, ['local', 'model'] as const, base.namingMode),
    showIndicator: typeof r.showIndicator === 'boolean' ? r.showIndicator : base.showIndicator,
  }
}

export const isEnabled = (c: Config) => c.preset !== 'standard'

/** The preset a set of roles matches, else custom. */
export const presetFor = (roles: Record<Role, Family>): PresetId =>
  (Object.keys(PRESETS) as (keyof typeof PRESETS)[]).find(p =>
    ROLES.every(r => PRESETS[p][r] === roles[r]),
  ) ?? 'custom'
