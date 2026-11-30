// Model Router (role -> model with user-approved fallback), Orchestration
// Engine (delegation strategy, local heuristic) and Context Manager (the
// short, stable texts handed to the orchestrator and to workers).
import type { Config, Facts, Family, Role, Route, Strategy } from '../../types'
import { decide, type Spend } from './entitlements'
import { FALLBACK } from './models'

export type Approvals = Partial<Record<Family, 'session' | 'denied'>>

/**
 * Picks the model a role runs on. The selected model first; then, only with
 * auto fallback on, each later model in the role's chain the person approved.
 * Every candidate passes the billing guard on its own.
 */
export function resolve(role: Role, cfg: Config, facts: Facts, spend: Spend, approvals: Approvals, now: number): Route {
  const requested = cfg.roles[role]
  const chain = FALLBACK[role]
  const later = cfg.autoFallback
    ? chain.slice(chain.indexOf(requested) + 1).filter(f => cfg.approvedFallbacks.includes(f))
    : []
  let firstReason = ''
  for (const family of [requested, ...later]) {
    const d = decide(cfg.billing, family, facts, spend, now)
    const isFallback = family !== requested
    if (d.verdict === 'allow') return { role, requested, family, verdict: 'allow', reason: d.reason, isFallback }
    if (d.verdict === 'ask') {
      if (approvals[family] === 'session') return { role, requested, family, verdict: 'allow', reason: `${d.reason} Approved for this session.`, isFallback }
      if (approvals[family] !== 'denied') return { role, requested, family, verdict: 'ask', reason: d.reason, isFallback }
    }
    if (!isFallback) firstReason = d.reason
  }
  return { role, requested, verdict: 'deny', reason: firstReason || 'No eligible model.', isFallback: false }
}

const CORE =
  'Model Orchestrator is on. You are the orchestrator: understand the request, plan, make the design decisions, review and write the final answer. ' +
  'Subagents you start with the Agent tool run on the worker model the person chose; leave the Agent model parameter unset. ' +
  'Give each subagent only the goal, the files and the constraints it needs, never the whole conversation. ' +
  'Run independent subagents in parallel, and never give two of them the same file to edit. ' +
  'Work from their summaries; open code yourself only where a decision needs it, and do not re-read what a subagent already reported. ' +
  'To continue a subagent\'s work, message it instead of starting a new one. Subagents do not start subagents.'

const BY_STRATEGY: Record<Strategy, string> = {
  conservative: 'Delegate only large, clearly separable work (many files, long test runs, wide searches). Do everything else yourself: each subagent starts a fresh context.',
  balanced: 'Delegate substantial implementation: multi-file edits, broad searches, test and build runs, long logs. Handle small requests (a question, one file, a few commands) yourself.',
  aggressive: 'Delegate nearly all reading, searching, editing and test runs. Keep planning, decisions and the final review yourself.',
  adaptive: 'Delegate substantial implementation and handle small requests yourself; each prompt may carry a one-line size hint from the mod.',
}

export const orchestratorSection = (s: Strategy) => `${CORE}\n${BY_STRATEGY[s]}`

export const WORKER_FOOTER =
  '\n\n---\nWhen done, reply in at most 15 lines, under these headings: Changes (file: what changed), Results (commands or tests and their outcome), Errors, Open issues. ' +
  'Do not paste file contents or long output. Do not start subagents.'

/** Local size heuristic for the adaptive strategy: no model call. */
export function sizeHint(text: string, contextPercent: number | undefined): 'small' | 'large' {
  const files = (text.match(/[\w./-]+\.\w{1,5}\b/g) ?? []).length
  const words = text.split(/\s+/).filter(Boolean).length
  const big = /\b(implement|refactor|migrate|build|add (a )?feature|rewrite|across|every|all files|test suite|end[- ]to[- ]end)\b/i.test(text)
  return big || files >= 3 || words > 120 || (contextPercent ?? 0) > 60 ? 'large' : 'small'
}

export const hintText = (size: 'small' | 'large') =>
  size === 'small'
    ? 'Model Orchestrator hint: this request looks small; handle it directly.'
    : 'Model Orchestrator hint: this request looks substantial; plan it, then delegate the implementation.'
