// Usage Tracker: provider-reported token counts per role and family, kept
// in session state only. Nothing leaves the machine.
import type { ModelUsage } from 'claude-code'

import type { Role, Tokens, Usage } from '../../types'
import { familyOf } from './models'

const zero = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 })

export const emptyUsage = (now: number): Usage => ({
  startedAt: now,
  byRole: { orchestrator: zero(), worker: zero(), naming: zero(), other: zero() },
  byFamily: {},
  failed: 0,
  delegations: 0,
  denied: 0,
  fallbacks: 0,
})

const add = (t: Tokens | undefined, u: ModelUsage): Tokens => {
  const b = t ?? zero()
  return {
    input: b.input + u.input_tokens,
    output: b.output + u.output_tokens,
    cacheRead: b.cacheRead + u.cache_read_input_tokens,
    cacheWrite: b.cacheWrite + u.cache_creation_input_tokens,
    requests: b.requests + 1,
  }
}

export function record(u: Usage, role: Role | 'other', model: string | undefined, usage: ModelUsage): Usage {
  const fam = familyOf(model) ?? 'other'
  return {
    ...u,
    byRole: { ...u.byRole, [role]: add(u.byRole[role], usage) },
    byFamily: { ...u.byFamily, [fam]: add(u.byFamily[fam], usage) },
  }
}

export const total = (u: Usage): Tokens =>
  Object.values(u.byRole).reduce(
    (a, t) => ({
      input: a.input + t.input,
      output: a.output + t.output,
      cacheRead: a.cacheRead + t.cacheRead,
      cacheWrite: a.cacheWrite + t.cacheWrite,
      requests: a.requests + t.requests,
    }),
    zero(),
  )

/** Tokens on Fable and Opus. */
export const premium = (u: Usage): number =>
  ['fable', 'opus'].reduce((n, f) => n + (u.byFamily[f]?.input ?? 0) + (u.byFamily[f]?.output ?? 0), 0)

export const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n))
