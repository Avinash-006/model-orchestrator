// Entitlement Manager, Subscription Manager, Promotion Manager, Billing Guard.
// Pure functions over Facts: everything the session can actually observe, and
// nothing it cannot (no plan tiers, prices, promotion dates or balances are assumed).
import type { Billing, BillingPolicy, Decision, Facts, Family, ModelStatus, Observation, Window } from '../../types'
import { familyOf, LABEL } from './models'

/** Provider errors are trusted for this long before the model is tried again. */
export const OBSERVATION_TTL_MS = 30 * 60 * 1000
/** Account facts are re-read after this long (no request is made to read them). */
export const FACTS_TTL_MS = 60 * 1000

export const STATUS_TEXT: Record<ModelStatus, string> = {
  included: 'Included in subscription (you confirmed)',
  promotional: 'Promotional access (you confirmed)',
  'promo-credits': 'Promotional credits (you confirmed)',
  paid: 'Paid usage required',
  limit: 'Usage limit reached',
  unavailable: 'Unavailable',
  restricted: 'Restricted by organization',
  unknown: 'Access unverified',
}

export const STATUS_SHORT: Record<ModelStatus, string> = {
  included: 'included',
  promotional: 'promo',
  'promo-credits': 'promo credits',
  paid: 'paid',
  limit: 'limit',
  unavailable: 'unavailable',
  restricted: 'restricted',
  unknown: 'unverified',
}

/**
 * Billing from how the session signed in and whether the provider reports
 * subscription rate-limit windows. Empty windows mean "not read yet" as often
 * as "no subscription", so they never prove API billing on their own.
 */
export function classifyBilling(authKind: string, windows: readonly Window[]): { billing: Billing; source: string } {
  if (authKind === 'api-key' || authKind === 'console') return { billing: 'api', source: `signed in with ${authKind}: every request is billed` }
  if (['bedrock', 'vertex', 'foundry', 'azure'].includes(authKind)) return { billing: 'cloud', source: `${authKind}: billed by the cloud provider` }
  if (windows.some(w => w.kind === 'five_hour' || w.kind === 'seven_day'))
    return { billing: 'subscription', source: 'provider reports subscription usage windows' }
  if (authKind === 'claude.ai') return { billing: 'unknown', source: 'claude.ai login, no usage windows reported yet' }
  return { billing: 'unknown', source: authKind === 'unknown' ? 'sign-in method not readable by mods' : `sign-in: ${authKind}` }
}

/** Maps a provider error kind (StopFailure's `error`) onto what it says about the model. */
export function statusFromError(error: string): ModelStatus | undefined {
  if (error === 'model_not_found') return 'unavailable'
  if (error === 'billing_error') return 'paid'
  if (error === 'rate_limit') return 'limit'
  if (error === 'oauth_org_not_allowed') return 'restricted'
  return undefined
}

const fresh = (o: Observation | undefined, now: number) => o?.error !== undefined && now - o.at < OBSERVATION_TTL_MS

/** One model's status for this account. Each family is judged on its own. */
export function statusOf(facts: Facts, family: Family, now: number): ModelStatus {
  if (facts.allowedModels?.length && !facts.allowedModels.some(m => familyOf(m) === family || m === family)) return 'restricted'
  const seen = facts.observed[family]
  const fromError = fresh(seen, now) ? statusFromError(seen!.error!) : undefined
  return fromError ?? facts.attest[family] ?? 'unknown'
}

export type Spend = { usd?: number; limitUsd: number }

/**
 * The billing guard: may the mod send this family a request under `policy`?
 * `allow` only where the request cannot draw on paid usage as far as the
 * session can verify, or where the policy permits paid usage.
 */
export function decide(policy: BillingPolicy, family: Family, facts: Facts, spend: Spend, now: number): Decision {
  const status = statusOf(facts, family, now)
  const name = `Claude ${LABEL[family]}`
  if (status === 'unavailable') return { verdict: 'deny', status, reason: `${name} is not available to this account (provider said model_not_found).` }
  if (status === 'restricted') return { verdict: 'deny', status, reason: `${name} is not permitted by your organization.` }
  if (status === 'limit') return { verdict: 'deny', status, reason: `${name} hit a rate or usage limit.` }

  let paidReason: string | undefined
  // Known signs of paid usage take precedence over account confirmations.
  if (facts.billing === 'api' || facts.billing === 'cloud') paidReason = `this session is billed per request (${facts.billingSource})`
  else if (facts.limitReached) paidReason = 'a subscription usage window is at 100%, so more usage may draw on usage credits'
  else if (status === 'paid') paidReason = `the provider asked for paid usage for ${name}`
  else if (status === 'promo-credits') paidReason = `${name} runs on promotional credits, which can't be told apart from paid credits once they run out`

  if (paidReason === undefined && policy === 'subscription-only' && family === 'fable' && status === 'unknown')
    return { verdict: 'deny', status, reason: 'Subscription only: Fable access is unverified. Confirm included or promotional access with /models fable, or choose another model.' }
  if (paidReason === undefined) return { verdict: 'allow', status, reason: `${name}: routed.` }
  if (policy === 'subscription-only') return { verdict: 'deny', status, reason: `Subscription only: ${paidReason}.` }
  if (policy === 'ask') return { verdict: 'ask', status, reason: `${name} may use paid usage: ${paidReason}.` }
  if (spend.limitUsd > 0 && (spend.usd ?? 0) >= spend.limitUsd)
    return { verdict: 'deny', status, reason: `Spend limit reached: estimated $${(spend.usd ?? 0).toFixed(2)} of $${spend.limitUsd.toFixed(2)}.` }
  return { verdict: 'allow', status, reason: `Paid usage allowed: ${paidReason}.` }
}

/** A short, non-reversible tag for an email so the store never holds the address. */
export function hashKey(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36)
}
