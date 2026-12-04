// Mocked entitlement scenarios against the pure billing guard and router.
// No request is made: Facts stand for what the session would observe.
import { describe, expect, test } from 'claude-code/testing'

import type { Config, Facts } from '../types'
import { classifyBilling, decide, OBSERVATION_TTL_MS, statusOf } from '../hooks/core/entitlements'
import { DEFAULTS, normalize, presetFor } from '../hooks/core/models'
import { localTitle, names, slug } from '../hooks/core/naming'
import { resolve, sizeHint } from '../hooks/core/router'
import { emptyUsage, premium, record } from '../hooks/core/usage'

const NOW = 1_000_000_000
const sub = (p: Partial<Facts> = {}): Facts => ({
  accountKey: 'acct',
  authKind: 'claude.ai',
  billing: 'subscription',
  billingSource: 'test',
  windows: [{ kind: 'five_hour', percentUsed: 12 }],
  limitReached: false,
  observed: {},
  attest: {},
  refreshedAt: NOW,
  ...p,
})
const cfg = (p: Partial<Config> = {}): Config => ({ ...DEFAULTS, ...p })
const none = { limitUsd: 0 }
const err = (error: string) => ({ error, at: NOW - 1000 })

describe('Pro', () => {
  test('without usage credits: Fable rejected for billing is not routed', () => {
    const f = sub({ attest: { opus: 'included', sonnet: 'included' }, observed: { fable: err('billing_error') } })
    expect(decide('subscription-only', 'fable', f, none, NOW).verdict).toBe('deny')
    expect(statusOf(f, 'fable', NOW)).toBe('paid')
    expect(decide('subscription-only', 'opus', f, none, NOW).verdict).toBe('allow')
  })
  test('with usage credits disabled: ask policy asks, never routes silently', () => {
    const f = sub({ observed: { fable: err('billing_error') } })
    expect(decide('ask', 'fable', f, none, NOW).verdict).toBe('ask')
  })
  test('with usage credits enabled: Fable is paid, routed only under allow-paid', () => {
    const f = sub({ attest: { fable: 'paid' } })
    expect(decide('subscription-only', 'fable', f, none, NOW).verdict).toBe('deny')
    expect(decide('ask', 'fable', f, none, NOW).verdict).toBe('ask')
    expect(decide('allow-paid', 'fable', f, none, NOW).verdict).toBe('allow')
  })
  test('with temporary Fable promotional access: Fable allowed under subscription-only', () => {
    expect(decide('subscription-only', 'fable', sub({ attest: { fable: 'promotional' } }), none, NOW).verdict).toBe('allow')
  })
})

describe('promotions', () => {
  test('unverified Fable is blocked, but other model policies are unchanged', () => {
    const f = sub({ observed: { opus: err('billing_error') } })
    expect(decide('subscription-only', 'fable', f, none, NOW).verdict).toBe('deny')
    expect(decide('allow-paid', 'fable', f, none, NOW).verdict).toBe('allow')
    expect(decide('subscription-only', 'sonnet', f, none, NOW).verdict).toBe('allow')
    expect(decide('subscription-only', 'opus', f, none, NOW).verdict).toBe('deny')
  })
  test('unverified Fable is denied for every role and only an approved fallback is used', () => {
    const c = cfg({ preset: 'custom', roles: { orchestrator: 'fable', worker: 'fable', naming: 'fable' } })
    for (const role of ['orchestrator', 'worker', 'naming'] as const) {
      const r = resolve(role, c, sub(), none, {}, NOW)
      expect(r.verdict).toBe('deny')
      expect(r.reason).toContain('unverified')
    }
    const r = resolve('orchestrator', { ...c, autoFallback: true, approvedFallbacks: ['opus'] }, sub(), none, {}, NOW)
    expect(r.family).toBe('opus')
    expect(r.isFallback).toBe(true)
  })
  test('direct promotional access does not override known usage-credit risk', () => {
    for (const f of [
      sub({ attest: { fable: 'promotional' }, limitReached: true }),
      sub({ attest: { fable: 'promotional' }, billing: 'api' }),
      sub({ attest: { fable: 'promotional' }, observed: { fable: err('billing_error') } }),
    ]) expect(decide('subscription-only', 'fable', f, none, NOW).verdict).toBe('deny')
  })
  test('a promotion for one Fable version: the provider rejecting the version routed overrides it', () => {
    const f = sub({ attest: { fable: 'promotional' }, observed: { fable: err('model_not_found') } })
    expect(statusOf(f, 'fable', NOW)).toBe('unavailable')
    expect(decide('allow-paid', 'fable', f, none, NOW).verdict).toBe('deny')
  })
  test('complimentary promotional credits are not treated as included', () => {
    const f = sub({ attest: { fable: 'promo-credits' } })
    expect(decide('subscription-only', 'fable', f, none, NOW).verdict).toBe('deny')
    expect(decide('ask', 'fable', f, none, NOW).verdict).toBe('ask')
  })
  test('exhausted promotional credits read as paid', () => {
    const f = sub({ attest: { fable: 'promo-credits' }, observed: { fable: err('billing_error') } })
    expect(statusOf(f, 'fable', NOW)).toBe('paid')
  })
  test('a promotion expiring mid-session falls back only to an approved, eligible model', () => {
    const before = sub({ attest: { fable: 'promotional', opus: 'included' } })
    const c = cfg({ preset: 'advanced', roles: { orchestrator: 'fable', worker: 'sonnet', naming: 'haiku' } })
    expect(resolve('orchestrator', c, before, none, {}, NOW).family).toBe('fable')
    const after = { ...before, observed: { fable: err('billing_error') } }
    expect(resolve('orchestrator', c, after, none, {}, NOW).verdict).toBe('deny') // fallback off by default
    const r = resolve('orchestrator', { ...c, autoFallback: true, approvedFallbacks: ['opus'] }, after, none, {}, NOW)
    expect(r.family).toBe('opus')
    expect(r.isFallback).toBe(true)
  })
  test('an observed error expires, so the model is tried again later', () => {
    const f = sub({ attest: { fable: 'promotional' }, observed: { fable: { error: 'rate_limit', at: NOW - OBSERVATION_TTL_MS - 1 } } })
    expect(statusOf(f, 'fable', NOW)).toBe('promotional')
  })
})

describe('Max, Ultra, Team, Enterprise', () => {
  test('Max with included Fable', () => {
    expect(decide('subscription-only', 'fable', sub({ attest: { fable: 'included' } }), none, NOW).verdict).toBe('allow')
  })
  test('Max with an exhausted Fable allowance', () => {
    const f = sub({ attest: { fable: 'included' }, observed: { fable: err('rate_limit') } })
    expect(decide('allow-paid', 'fable', f, none, NOW).status).toBe('limit')
    expect(decide('allow-paid', 'fable', f, none, NOW).verdict).toBe('deny')
  })
  test('Ultra with premium access confirmed', () => {
    const f = sub({ attest: { fable: 'included', opus: 'included', sonnet: 'included', haiku: 'included' } })
    for (const m of ['fable', 'opus', 'sonnet', 'haiku'] as const) expect(decide('subscription-only', m, f, none, NOW).verdict).toBe('allow')
  })
  test('Team Standard and Team Premium: the plan name restricts nothing by itself', () => {
    for (const orgType of ['claude_team', 'claude_team_premium'])
      expect(decide('subscription-only', 'opus', sub({ orgType }), none, NOW).verdict).toBe('allow')
  })
  test('Enterprise managed availableModels restricts even a confirmed model', () => {
    const f = sub({ orgType: 'claude_enterprise', allowedModels: ['sonnet', 'claude-haiku-x'], attest: { opus: 'included', fable: 'included' } })
    expect(statusOf(f, 'opus', NOW)).toBe('restricted')
    expect(statusOf(f, 'fable', NOW)).toBe('restricted')
    expect(statusOf(f, 'haiku', NOW)).toBe('unknown')
    expect(decide('allow-paid', 'opus', f, none, NOW).verdict).toBe('deny')
  })
})

describe('billing', () => {
  test('API billing: every request is paid', () => {
    const { billing } = classifyBilling('api-key', [])
    const f = sub({ authKind: 'api-key', billing, windows: [] })
    expect(billing).toBe('api')
    expect(decide('subscription-only', 'haiku', f, none, NOW).verdict).toBe('deny')
    expect(decide('allow-paid', 'haiku', f, { usd: 1, limitUsd: 5 }, NOW).verdict).toBe('allow')
    expect(decide('allow-paid', 'haiku', f, { usd: 5, limitUsd: 5 }, NOW).verdict).toBe('deny')
  })
  test('unknown subscription: a claude.ai login with no windows yet is unknown, not API', () => {
    expect(classifyBilling('claude.ai', []).billing).toBe('unknown')
    expect(classifyBilling('claude.ai', [{ kind: 'five_hour', percentUsed: 1 }]).billing).toBe('subscription')
  })
  test('billing not yet read does not block routing', () => {
    const f = sub({ billing: 'unknown', windows: [] })
    expect(decide('subscription-only', 'sonnet', f, none, NOW).verdict).toBe('allow')
  })
  test('a usage window at 100% treats further usage as possibly paid', () => {
    const f = sub({ limitReached: true, attest: { sonnet: 'included' } })
    expect(decide('subscription-only', 'sonnet', f, none, NOW).verdict).toBe('deny')
  })
  test('billing protection rejection, then explicitly approved paid usage', () => {
    const f = sub({ attest: { fable: 'paid' } })
    const c = cfg({ billing: 'ask', preset: 'advanced', roles: { orchestrator: 'fable', worker: 'sonnet', naming: 'haiku' } })
    expect(resolve('orchestrator', c, f, none, {}, NOW).verdict).toBe('ask')
    expect(resolve('orchestrator', c, f, none, { fable: 'denied' }, NOW).verdict).toBe('deny')
    expect(resolve('orchestrator', c, f, none, { fable: 'session' }, NOW).verdict).toBe('allow')
  })
})

describe('roles are judged independently', () => {
  test('worker restriction leaves the orchestrator routed', () => {
    const f = sub({ attest: { opus: 'included' }, allowedModels: ['opus', 'haiku'] })
    expect(resolve('orchestrator', cfg(), f, none, {}, NOW).verdict).toBe('allow')
    expect(resolve('worker', cfg(), f, none, {}, NOW).verdict).toBe('deny')
  })
  test('naming restriction', () => {
    const f = sub({ attest: { haiku: 'included', sonnet: 'included' }, allowedModels: ['sonnet'] })
    const c = cfg()
    expect(resolve('naming', c, f, none, {}, NOW).verdict).toBe('deny')
    expect(resolve('naming', { ...c, autoFallback: true, approvedFallbacks: ['haiku'] }, f, none, {}, NOW).verdict).toBe('deny')
  })
  test('worker fallback Opus to Sonnet to Haiku skips unapproved models', () => {
    const f = sub({ attest: { haiku: 'included', sonnet: 'included' }, observed: { opus: err('model_not_found') } })
    const c = cfg({ preset: 'max-quality', roles: { orchestrator: 'fable', worker: 'opus', naming: 'sonnet' }, autoFallback: true, approvedFallbacks: ['haiku'] })
    expect(resolve('worker', c, f, none, {}, NOW).family).toBe('haiku')
  })
})

describe('configuration', () => {
  test('outdated or invalid stored values fall back to defaults', () => {
    const c = normalize({ preset: 'turbo', orchestrator: 'claude-3-opus', billingPolicy: 'free-for-all', maxParallel: 999 })
    expect(c.preset).toBe('balanced')
    expect(c.billing).toBe('subscription-only')
    expect(c.maxParallel).toBe(16)
  })
  test('a preset sets every role; custom uses the rows', () => {
    expect(normalize({ preset: 'economy' }).roles.worker).toBe('haiku')
    expect(normalize({ preset: 'custom', worker: 'opus', naming: 'sonnet' }).roles).toEqual({ orchestrator: 'opus', worker: 'opus', naming: 'sonnet' })
    expect(presetFor({ orchestrator: 'fable', worker: 'opus', naming: 'sonnet' })).toBe('max-quality')
  })
  test('defaults: Balanced, subscription-only, fallback off', () => {
    expect([DEFAULTS.preset, DEFAULTS.billing, DEFAULTS.autoFallback, DEFAULTS.strategy]).toEqual(['balanced', 'subscription-only', false, 'balanced'])
  })
})

describe('naming, heuristics, usage', () => {
  test('local names need no model', () => {
    expect(localTitle('Please fix the login redirect bug in auth.ts')).toBe('Fix login redirect bug auth.ts')
    expect(slug('Add dark mode to the settings page!')).toBe('add-dark-mode-settings-page')
    expect(names('Refactor payment retries').branch).toBe('feat/refactor-payment-retries')
  })
  test('size heuristic', () => {
    expect(sizeHint('what does this function return?', 10)).toBe('small')
    expect(sizeHint('refactor the auth module across all services', 10)).toBe('large')
  })
  test('usage is split by role and family', () => {
    let u = emptyUsage(0)
    u = record(u, 'orchestrator', 'claude-opus-x', { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 50, cache_creation_input_tokens: 5 })
    u = record(u, 'worker', 'claude-haiku-x', { input_tokens: 400, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
    expect(u.byRole.worker.input).toBe(400)
    expect(u.byFamily.opus?.cacheRead).toBe(50)
    expect(premium(u)).toBe(110)
  })
})
