// Compatibility layer and the IO side of the entitlement and configuration
// managers: every read goes through a documented `$` call, each wrapped so a
// call the host refuses (identity under the privacy mod, say) reads as unknown.
import { atom, read, update, type EngineInterface, type PluginOptions } from 'claude-code'

import type { Attestation, Config, Facts, Family, Observation, Window } from '../types'
import { classifyBilling, FACTS_TTL_MS, hashKey } from './core/entitlements'
import { DEFAULTS, FAMILIES, normalize } from './core/models'

// State refs: the scan reads them only from this file's own atom() calls.
const FACTS = atom({ plugin: 'model-orchestrator', key: 'facts' } as const, null, { shape: 'facts-1' })
const CONFIG = atom({ plugin: 'model-orchestrator', key: 'config' } as const, null, { shape: 'config-1' })
const APPROVALS = atom({ plugin: 'model-orchestrator', key: 'approvals' } as const, {})
const SCOPE = atom({ plugin: 'model-orchestrator', key: 'scope' } as const, 'global')

const attempt = async <T>(f: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await f()
  } catch {
    return undefined
  }
}

const attestKey = (acct: string) => `attest:${acct}`
const fallbackKey = (acct: string) => `fallbacks:${acct}`
const projectKey = (acct: string, root: string) => `project:${acct}:${hashKey(root)}`

/** Re-reads account facts. No inference request is made. */
export async function refreshFacts($: EngineInterface, force = false): Promise<Facts> {
  const now = await $.clock.now()
  const old = await read($, FACTS)
  if (!force && old && now - old.refreshedAt < FACTS_TTL_MS) return old

  const id = await attempt(() => $.session.identity())
  const meter = await attempt(() => $.session.usage())
  const allowed = await attempt(() => $.settings.read({ key: 'availableModels' }))
  const native = await attempt(() => $.session.model())
  const authKind = id?.kind ?? 'unknown'
  const windows: Window[] = (meter?.rateLimits ?? []).map(w => ({ kind: w.kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt }))
  const { billing, source } = classifyBilling(authKind, windows)
  // The email is hashed, never stored. With no identity readable, all accounts share one key.
  const accountKey = id?.organizationId ?? (id?.email ? `u${hashKey(id.email)}` : authKind === 'unknown' ? 'default' : authKind)

  const sameAccount = old?.accountKey === accountKey
  if (old && !sameAccount) {
    await update($, APPROVALS, () => ({}))
    $.ui.toast('Model Orchestrator: account changed, model eligibility re-read.')
  }
  const storedAttest = ((await $.store.get(attestKey(accountKey))) ?? {}) as Record<string, unknown>
  const attest: Partial<Record<Family, Attestation>> = {}
  for (const f of FAMILIES) {
    // Positive Fable confirmations are session-only. Never inherit an old promotion from storage.
    const a = f === 'fable'
      ? (sameAccount ? old?.attest.fable : undefined) ?? (storedAttest.fable === 'paid' || storedAttest.fable === 'promo-credits' ? storedAttest.fable : undefined)
      : storedAttest[f]
    if (a === 'included' || a === 'promotional' || a === 'promo-credits' || a === 'paid') attest[f] = a
  }
  const next: Facts = {
    accountKey,
    authKind,
    billing,
    billingSource: source,
    windows,
    limitReached: windows.some(w => w.percentUsed >= 100),
    orgType: id?.organizationType,
    allowedModels: Array.isArray(allowed) ? allowed.filter((m): m is string => typeof m === 'string') : undefined,
    nativeModel: native,
    observed: sameAccount ? old!.observed : {},
    attest,
    refreshedAt: now,
  }
  await update($, FACTS, () => next)
  return next
}

export async function confirmFable($: EngineInterface, access: 'included' | 'promotional' | undefined) {
  await refreshFacts($, true)
  await update($, FACTS, f => f ? { ...f, attest: { ...f.attest, fable: access } } : f)
}

export async function observe($: EngineInterface, family: Family, o: Observation) {
  await update($, FACTS, f => (f ? { ...f, observed: { ...f.observed, [family]: o } } : f))
}

/** Global config (the /config rows) under this account's and project's overrides. */
export async function loadConfig($: EngineInterface, options: PluginOptions): Promise<Config> {
  const f = await refreshFacts($)
  const global = normalize(options, DEFAULTS)
  const root = (await attempt(() => $.session.root())) ?? ''
  const override = await $.store.get(projectKey(f.accountKey, root))
  const merged = override ? normalize({ ...global, ...(override as object), roles: { ...global.roles, ...((override as { roles?: object }).roles ?? {}) } }, global) : global
  const fallbacks = await $.store.get(fallbackKey(f.accountKey))
  const cfg = normalize({ ...merged, approvedFallbacks: fallbacks ?? merged.approvedFallbacks }, merged)
  await update($, CONFIG, () => cfg)
  return cfg
}

export async function hasProjectOverride($: EngineInterface): Promise<boolean> {
  const f = await refreshFacts($)
  const root = (await attempt(() => $.session.root())) ?? ''
  return (await $.store.get(projectKey(f.accountKey, root))) !== undefined
}

const ROW: Record<string, string> = {
  preset: 'preset',
  orchestrator: 'orchestrator',
  worker: 'worker',
  naming: 'naming',
  billing: 'billingPolicy',
  strategy: 'strategy',
  autoFallback: 'autoFallback',
}

/**
 * Saves a change from the /models pane: to this project's override, or to the
 * global /config rows through `$.config.set`, as the person chose.
 */
export async function saveConfig($: EngineInterface, patch: Partial<Config>, options: PluginOptions): Promise<PluginOptions> {
  const f = await refreshFacts($)
  const { approvedFallbacks, roles, ...rest } = patch
  if (approvedFallbacks) await $.store.set(fallbackKey(f.accountKey), approvedFallbacks)
  if ((await read($, SCOPE)) === 'project') {
    const root = (await attempt(() => $.session.root())) ?? ''
    const key = projectKey(f.accountKey, root)
    const old = ((await $.store.get(key)) ?? {}) as Partial<Config>
    await $.store.set(key, { ...old, ...rest, roles: { ...(old.roles ?? {}), ...(roles ?? {}) } })
    await loadConfig($, options)
    return options
  }
  const flat: Record<string, unknown> = { ...rest, ...(roles ?? {}) }
  const rows = (await attempt(() => $.config.list())) ?? []
  const next: Record<string, unknown> = { ...options }
  for (const [field, value] of Object.entries(flat)) {
    const name = ROW[field]
    if (!name || value === undefined) continue
    next[name] = value
    const row = rows.find(r => r.provider.plugin === $.plugin.name && r.key.endsWith(`.${name}`))
    if (row) await attempt(() => $.config.set({ key: row.key, value: value as string | boolean }))
  }
  // A row change reloads the module with new options; until then the pane shows these.
  await loadConfig($, next as PluginOptions)
  return next as PluginOptions
}

export async function resetConfig($: EngineInterface, options: PluginOptions): Promise<PluginOptions> {
  const f = await refreshFacts($)
  const root = (await attempt(() => $.session.root())) ?? ''
  await $.store.delete(projectKey(f.accountKey, root))
  await $.store.delete(fallbackKey(f.accountKey))
  if ((await read($, SCOPE)) === 'project') {
    await loadConfig($, options)
    return options
  }
  const { approvedFallbacks: _, ...defaults } = DEFAULTS
  return saveConfig($, defaults, options)
}

export async function spend($: EngineInterface, cfg: Config) {
  const meter = await attempt(() => $.session.usage())
  return { usd: meter?.cost?.usd, limitUsd: cfg.spendLimitUsd }
}
