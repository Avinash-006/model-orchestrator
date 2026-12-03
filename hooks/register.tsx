// Model Orchestrator: wires the core (models, entitlements, router, naming,
// usage) to Claude Code's documented events. Worker Manager and the hooks
// that route live here; everything they decide is a pure function in core/.
import { atom, read, update, type EngineInterface, type PluginOptions, type Register } from 'claude-code'

import type { Config, Family, Role, Route } from '../types'
import { decide, STATUS_SHORT, STATUS_TEXT, statusFromError } from './core/entitlements'
import { FAMILIES, familyOf, isEnabled, LABEL, presetFor, ROLE_OPTIONS } from './core/models'
import { localTitle, names, namingPrompt } from './core/naming'
import { hintText, orchestratorSection, resolve, sizeHint, WORKER_FOOTER } from './core/router'
import { emptyUsage, fmt, premium, record, total } from './core/usage'
import { confirmFable, loadConfig, observe, refreshFacts, resetConfig, saveConfig, spend } from './engine'
import { band, chip, pane, type Actions } from './ui/views'

// State refs: the scan reads them only from this file's own atom() calls.
const FACTS = atom({ plugin: 'model-orchestrator', key: 'facts' } as const, null, { shape: 'facts-1' })
const CONFIG = atom({ plugin: 'model-orchestrator', key: 'config' } as const, null, { shape: 'config-1' })
const ROUTE = atom({ plugin: 'model-orchestrator', key: 'route' } as const, null, { shape: 'route-1' })
const USAGE = atom({ plugin: 'model-orchestrator', key: 'usage' } as const, null, { shape: 'usage-1' })
const WORKERS = atom({ plugin: 'model-orchestrator', key: 'workers' } as const, [], { shape: 'workers-1' })
const CLAIMS = atom({ plugin: 'model-orchestrator', key: 'claims' } as const, {})
const APPROVALS = atom({ plugin: 'model-orchestrator', key: 'approvals' } as const, {})
const EFFECTIVE = atom({ plugin: 'model-orchestrator', key: 'effective' } as const, {})
const VIEW = atom({ plugin: 'model-orchestrator', key: 'view' } as const, 'models')
const SCOPE = atom({ plugin: 'model-orchestrator', key: 'scope' } as const, 'global')
const NOTICE = atom({ plugin: 'model-orchestrator', key: 'notice' } as const, null)
const TITLED = atom({ plugin: 'model-orchestrator', key: 'titled' } as const, false)

const PANE = 'model-orchestrator'
const ROLE_ROWS: Record<string, Role> = { orchestrator: 'orchestrator', worker: 'worker', naming: 'naming' }
const HARD = new Set(['unavailable', 'restricted'])

// Options as the last load gave them, updated by the pane until the rows reload the module.
let opts: PluginOptions = {}


const cfgOf = async ($: EngineInterface): Promise<Config> => (await read($, CONFIG)) ?? loadConfig($, opts)

const routeFor = async ($: EngineInterface, role: Role, cfg: Config): Promise<Route> => {
  const facts = await refreshFacts($)
  return resolve(role, cfg, facts, await spend($, cfg), await read($, APPROVALS), await $.clock.now())
}

const bump = ($: EngineInterface, k: 'denied' | 'fallbacks' | 'failed' | 'delegations') =>
  $.clock.now().then(now => update($, USAGE, u => ({ ...(u ?? emptyUsage(now)), [k]: (u?.[k] ?? 0) + 1 })))

/** Asks before a request that may be paid. A dismissed dialog, or none possible, is a no. */
const askPaid = async ($: EngineInterface, r: Route, purpose: string): Promise<boolean> => {
  const f = r.family!
  let yes = false
  try {
    const answer = await $.ui.ask(`${r.reason} Use Claude ${LABEL[f]} for ${purpose}? Its cost can't be verified before the request.`, {
      header: 'Paid usage',
      options: ['Allow this session', 'Not now'],
    })
    yes = answer === 'Allow this session'
  } catch {}
  await update($, APPROVALS, a => ({ ...a, [f]: yes ? 'session' : 'denied' }))
  return yes
}

let menuEntry: string | undefined

/**
 * Publishes the orchestrator as an entry in Claude Code's own model menu, through
 * its documented custom-option variables. Picking it switches to the orchestrator
 * model, which PostModelSwitch then treats as the orchestrator pick.
 */
const publishMenuEntry = async ($: EngineInterface, cfg: Config) => {
  const on = isEnabled(cfg)
  const r = cfg.roles
  const desc = `Workers ${LABEL[r.worker]} · Naming ${cfg.namingMode === 'local' ? 'local' : LABEL[r.naming]} · Model Orchestrator`
  const key = on ? `${r.orchestrator}|${desc}` : ''
  if (key === menuEntry) return
  menuEntry = key
  const res = await $.env.set('ANTHROPIC_CUSTOM_MODEL_OPTION', on ? r.orchestrator : undefined)
  if (res.deny) await say($, `Model menu entry not set: ${res.deny}`)
  await $.env.set('ANTHROPIC_CUSTOM_MODEL_OPTION_NAME', on ? `Orchestrator · ${LABEL[r.orchestrator]}` : undefined)
  await $.env.set('ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION', on ? desc : undefined)
}

/** The orchestrator's route for the next turn; asks nothing. */
const refreshRoute = async ($: EngineInterface) => {
  const cfg = await cfgOf($)
  await publishMenuEntry($, cfg).catch(() => undefined)
  const before = await read($, ROUTE)
  const r = isEnabled(cfg) ? await routeFor($, 'orchestrator', cfg) : null
  await update($, ROUTE, () => r)
  if (r?.verdict === 'allow' && r.isFallback && r.family !== before?.family) {
    await bump($, 'fallbacks')
    $.ui.toast(`Orchestrator fell back to ${LABEL[r.family!]}: Claude ${LABEL[r.requested]} is not usable (${r.reason})`)
  }
  return r
}

/** Workers still running, reconciled with the runtime's own list so an interrupted one stops counting. */
const liveWorkers = async ($: EngineInterface) => {
  const ws = await read($, WORKERS)
  let list: readonly { id: string; taskStatus: string }[] | undefined
  try {
    list = await $.agent.list()
  } catch {}
  if (!list) return ws.filter(w => w.state === 'running')
  const alive = new Set(list.filter(a => a.taskStatus === 'running' || a.taskStatus === 'pending').map(a => a.id))
  if (ws.some(w => w.state === 'running' && !alive.has(w.id)))
    await update($, WORKERS, xs => xs.map(w => (w.state === 'running' && !alive.has(w.id) ? { ...w, state: 'done' as const } : w)))
  return ws.filter(w => w.state === 'running' && alive.has(w.id))
}

const say = ($: EngineInterface, text: string | null) => update($, NOTICE, () => text)

const apply = async ($: EngineInterface, patch: Partial<Config>) => {
  opts = await saveConfig($, patch, opts)
  await refreshRoute($)
}

const actions = ($: EngineInterface): Actions => ({
  open: () => void $.ui.open({ id: PANE, title: 'Models', focus: true, closeOnEscape: true }),
  setPreset: p =>
    void (async () => {
      const cfg = await cfgOf($)
      await say($, null)
      await apply($, p === 'custom' ? { preset: 'custom', roles: cfg.roles } : { preset: p })
    })(),
  setRole: (role, f) =>
    void (async () => {
      const cfg = await cfgOf($)
      const d = decide(cfg.billing, f, await refreshFacts($), { limitUsd: cfg.spendLimitUsd }, await $.clock.now())
      if (HARD.has(d.status)) return say($, `${d.reason} Not selected.`)
      const roles = { ...cfg.roles, [role]: f }
      await say($, d.verdict === 'allow' ? null : `Selected, but not routed yet: ${d.reason}`)
      await apply($, { roles, preset: presetFor(roles) === 'custom' ? 'custom' : presetFor(roles) })
    })(),
  setPolicy: v =>
    void (async () => {
      await update($, APPROVALS, () => ({}))
      await apply($, { billing: v as Config['billing'] })
    })(),
  setStrategy: v => void apply($, { strategy: v as Config['strategy'] }),
  toggleFallback: () => void cfgOf($).then(c => apply($, { autoFallback: !c.autoFallback })),
  toggleApproved: f =>
    void cfgOf($).then(c =>
      apply($, {
        approvedFallbacks: c.approvedFallbacks.includes(f) ? c.approvedFallbacks.filter(x => x !== f) : [...c.approvedFallbacks, f],
      }),
    ),
  setScope: s =>
    void (async () => {
      await update($, SCOPE, () => s)
      await loadConfig($, opts)
      await refreshRoute($)
    })(),
  setView: v => void update($, VIEW, () => v),
  reset: () =>
    void (async () => {
      opts = await resetConfig($, opts)
      await update($, APPROVALS, () => ({}))
      await confirmFable($, undefined)
      await say($, 'Reset to defaults.')
      await refreshRoute($)
    })(),
})

const statusText = async ($: EngineInterface) => {
  const cfg = await cfgOf($)
  const facts = await refreshFacts($, true)
  const now = await $.clock.now()
  const r = await read($, ROUTE)
  const eff = await read($, EFFECTIVE)
  const u = await read($, USAGE)
  const lines = [
    `Model Orchestrator: ${isEnabled(cfg) ? cfg.preset : 'off (Standard Claude)'}, billing ${cfg.billing}, strategy ${cfg.strategy}, auto fallback ${cfg.autoFallback ? 'on' : 'off'}`,
    `Account: ${facts.authKind}, ${facts.billing} (${facts.billingSource})${facts.windows.length ? `, windows ${facts.windows.map(w => `${w.kind} ${w.percentUsed}%`).join(', ')}` : ''}`,
    `Native /model: ${facts.nativeModel ?? 'unknown'}; orchestrator last ran on ${eff.orchestrator ?? 'nothing yet'}`,
    ...(['orchestrator', 'worker', 'naming'] as const).map(role => {
      const d = decide(cfg.billing, cfg.roles[role], facts, { limitUsd: cfg.spendLimitUsd }, now)
      return `${role}: ${LABEL[cfg.roles[role]]}, ${d.verdict === 'allow' ? 'routed' : d.verdict === 'ask' ? 'asks first' : 'not routed'} (${d.reason})`
    }),
    `Models: ${FAMILIES.map(f => `${LABEL[f]} ${STATUS_SHORT[decide(cfg.billing, f, facts, { limitUsd: 0 }, now).status]}`).join(', ')}`,
    r?.isFallback && r.family ? `Fallback active: orchestrator on ${LABEL[r.family]}` : '',
    u ? `Tokens this session: ${fmt(total(u).input)} in, ${fmt(total(u).output)} out, premium ${fmt(premium(u))}, ${u.delegations} delegations` : '',
  ]
  return lines.filter(Boolean).join('\n')
}

const nameWithModel = async ($: EngineInterface, cfg: Config, text: string): Promise<string> => {
  const r = await routeFor($, 'naming', cfg)
  if (r.verdict !== 'allow' || !r.family) return localTitle(text)
  try {
    const res = await $.model.complete({ model: r.family, prompt: namingPrompt(text), maxTokens: 20, timeoutMs: 8000 })
    const now = await $.clock.now()
    await update($, USAGE, u => record(u ?? emptyUsage(now), 'naming', r.family, res.usage))
    await update($, EFFECTIVE, x => ({ ...x, naming: r.family }))
    if (!res.isAnswered) return localTitle(text)
    const t = (res.text.split('\n')[0] ?? '').replace(/^["'#*\s]+|["'.*\s]+$/g, '').slice(0, 60)
    return t || localTitle(text)
  } catch {
    return localTitle(text)
  }
}

export const register: Register = (on, options) => {
  opts = options

  // ---- lifecycle -----------------------------------------------------------

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'models',
      description: 'Choose orchestrator, worker and naming models (Model Orchestrator)',
      argumentHint: '[status | fable | name <text> | on | off | reset]',
    })
    await refreshFacts($, true)
    await loadConfig($, opts)
    const now = await $.clock.now()
    if (!(await read($, USAGE))) await update($, USAGE, () => emptyUsage(now))
    await refreshRoute($)
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits') || e.changed.includes('cost')) {
      await refreshFacts($, true)
      await refreshRoute($)
    }
    return next(e)
  })

  // The native /model picker is the orchestrator selector: an explicit pick of
  // Fable or Opus becomes the orchestrator; Sonnet or Haiku pauses the reroute.
  on('classic.PostModelSwitch', async ($, e, next) => {
    await refreshFacts($, true)
    const cfg = await cfgOf($)
    const fam = familyOf(e.to_model)
    if (isEnabled(cfg) && fam && (e.source === 'picker' || e.source === 'command')) {
      if (fam === 'fable' || fam === 'opus') {
        await update($, EFFECTIVE, x => ({ ...x, nativePick: undefined }))
        if (cfg.roles.orchestrator !== fam) {
          const roles = { ...cfg.roles, orchestrator: fam }
          await apply($, { roles, preset: presetFor(roles) })
        }
      } else {
        await update($, EFFECTIVE, x => ({ ...x, nativePick: e.to_model }))
        $.ui.toast(`You picked ${LABEL[fam]} in /model, so the main conversation stays on it. Pick Opus or Fable to route it again.`)
      }
    }
    await refreshRoute($)
    return next(e)
  })

  // ---- /models -------------------------------------------------------------

  on('command.run', { command: 'models' }, async ($, e) => {
    const [sub, ...rest] = e.args.trim().split(/\s+/)
    const a = actions($)
    if (!sub) {
      await $.ui.open({ id: PANE, title: 'Models', focus: true, closeOnEscape: true })
      return { text: 'Model Orchestrator panel opened.', isTextDisplayOnly: true }
    }
    if (sub === 'status') return { text: await statusText($), isTextDisplayOnly: true }
    if (sub === 'fable') {
      const [value] = rest
      if (rest.length !== 1 || (value !== 'included' && value !== 'promotional' && value !== 'clear'))
        return { text: 'Use /models fable included if your plan includes Fable, /models fable promotional for direct promotional access (not credits), or /models fable clear. Confirmations apply to this session only.', isTextDisplayOnly: true }
      await confirmFable($, value === 'clear' ? undefined : value)
      await refreshRoute($)
      return { text: value === 'clear' ? 'Fable access confirmation cleared.' : 'Fable access confirmed for this session. Clear it if your plan or promotion changes.', isTextDisplayOnly: true }
    }
    if (sub === 'on' || sub === 'off') {
      a.setPreset(sub === 'on' ? 'balanced' : 'standard')
      return { text: `Model Orchestrator ${sub === 'on' ? 'on (Balanced)' : 'off: Standard Claude behaviour'}.`, isTextDisplayOnly: true }
    }
    if (sub === 'reset') {
      a.reset()
      return { text: 'Model Orchestrator reset to defaults.', isTextDisplayOnly: true }
    }
    if (sub === 'name') {
      const text = rest.join(' ')
      if (!text) return { text: 'Usage: /models name <what the thing is about>', isTextDisplayOnly: true }
      const cfg = await cfgOf($)
      const n = names(text)
      const title = cfg.namingMode === 'model' && isEnabled(cfg) ? await nameWithModel($, cfg, text) : n.title
      return {
        text: `Title: ${title}\nFile: ${n.file}\nBranch: ${n.branch}\nLabel: ${n.label}`,
        isTextDisplayOnly: true,
      }
    }
    return { text: 'Usage: /models [status | fable | name <text> | on | off | reset]', isTextDisplayOnly: true }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => pane($, e, await cfgOf($), actions($)))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const cfg = await read($, CONFIG)
    if (!cfg || !cfg.showIndicator || e.props.hasSurvey) return next(e)
    return band($, e, cfg, actions($))
  })

  // Beside the model chip in the prompt footer; the engine's own mode labels stay.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const cfg = await read($, CONFIG)
    if (!cfg) return next(e)
    return chip($, e, cfg, actions($), await next(e))
  })

  // ---- native /config rows and the native /model picker ---------------------

  on('config.describe', async ($, e, next) => {
    const r = await next(e)
    const role = ROLE_ROWS[e.key.split('.').pop() ?? '']
    const facts = await read($, FACTS)
    const cfg = await read($, CONFIG)
    if (e.provider.plugin !== $.plugin.name || !role || !facts || !cfg) return r
    const now = await $.clock.now()
    const now_ = ROLE_OPTIONS[role]
      .map(f => `${LABEL[f]}: ${STATUS_SHORT[decide(cfg.billing, f, facts, { limitUsd: cfg.spendLimitUsd }, now).status]}`)
      .join(' · ')
    return { ...r, description: `${r.description ?? ''} Now: ${now_}.`.trim() }
  })

  on('config.set', async ($, e, next) => {
    const role = ROLE_ROWS[e.key.split('.').pop() ?? '']
    if (e.provider.plugin !== $.plugin.name || !role || typeof e.value !== 'string') return next(e)
    const cfg = await cfgOf($)
    const d = decide(cfg.billing, e.value as Family, await refreshFacts($), { limitUsd: cfg.spendLimitUsd }, await $.clock.now())
    return HARD.has(d.status) ? { deny: d.reason } : next(e)
  }).catch(($, e, next) => next(e))

  on('classic.PreModelSwitch', async ($, e, next) => {
    const r = await next(e)
    const cfg = await cfgOf($)
    const fam = familyOf(e.to_model ?? e.requested_model ?? undefined)
    if (!isEnabled(cfg) || !fam || r.permissionDecision === 'deny') return r
    const facts = await refreshFacts($)
    const d = decide(cfg.billing, fam, facts, await spend($, cfg), await $.clock.now())
    if (HARD.has(d.status)) return { ...r, permissionDecision: 'deny', permissionDecisionReason: `Model Orchestrator: ${d.reason}` }
    if (fam === 'fable' && cfg.billing === 'subscription-only' && d.verdict !== 'allow')
      return { ...r, permissionDecision: 'deny', permissionDecisionReason: `Model Orchestrator: ${d.reason}` }
    // Other models still need positive evidence of paid usage before asking.
    const evidence = d.status === 'paid' || d.status === 'promo-credits' || facts.limitReached || facts.billing === 'api' || facts.billing === 'cloud'
    if (d.verdict !== 'allow' && evidence) return { ...r, permissionDecision: 'ask', permissionDecisionReason: `Model Orchestrator: ${d.reason}` }
    return r
  })

  // ---- orchestrator ----------------------------------------------------------

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    const cfg = await read($, CONFIG)
    if (!cfg || !isEnabled(cfg)) return r
    // Delegation guidance only while workers really run on the worker model; else
    // it would push more fresh-context subagents onto the parent's (premium) model.
    if ((await routeFor($, 'worker', cfg)).verdict !== 'allow') return r
    return { sections: [...r.sections, { id: 'model-orchestrator:orchestrator', text: orchestratorSection(cfg.strategy), scope: 'session' as const }] }
  })

  on('prompt.submit', async ($, e, next) => {
    const cfg = await cfgOf($)
    if (!isEnabled(cfg) || e.command || e.isMeta) return next(e)
    let r = await refreshRoute($)
    if (r?.verdict === 'ask') {
      const yes = await askPaid($, r, 'the orchestrator (main conversation)')
      r = yes ? { ...r, verdict: 'allow' } : { ...r, verdict: 'deny', family: undefined }
      await update($, ROUTE, () => r)
    }
    if (cfg.strategy !== 'adaptive') return next(e)
    let percent: number | undefined
    try {
      percent = (await $.session.usage()).context.percent
    } catch {}
    return next({ ...e, context: [...(e.context ?? []), hintText(sizeHint(e.text, percent))] })
  })

  on('turn.step', async function* ($, e, next) {
    const cfg = await read($, CONFIG)
    const paused = (await read($, EFFECTIVE)).nativePick !== undefined
    const r = e.agentId === undefined && cfg && isEnabled(cfg) && !paused ? await read($, ROUTE) : null
    const target = r?.verdict === 'allow' && r.family && familyOf(e.model) !== r.family ? r.family : undefined
    // A denied route may otherwise fall through to Claude Code's native model
    // or a worker override. Check the actual candidate before any Fable request.
    if (cfg && isEnabled(cfg) && cfg.billing === 'subscription-only' && familyOf(target ?? e.model) === 'fable') {
      const d = decide(cfg.billing, 'fable', await refreshFacts($), await spend($, cfg), await $.clock.now())
      if (d.verdict !== 'allow') {
        await bump($, 'denied')
        return { turnId: e.turnId, index: e.index, answer: d.reason, toolUses: [], stopReason: 'end_turn', usage: null }
      }
    }
    const res = yield* next(target ? { ...e, model: target } : e)

    const now = await $.clock.now()
    const model = res.usage?.model ?? target ?? e.model
    const ws = await read($, WORKERS)
    const role = e.agentId === undefined ? 'orchestrator' : ws.some(w => w.id === e.agentId) ? 'worker' : 'other'
    if (res.usage) await update($, USAGE, u => record(u ?? emptyUsage(now), role, model, res.usage!))
    if (e.agentId === undefined) await update($, EFFECTIVE, x => ({ ...x, orchestrator: model }))
    const fam = familyOf(model)
    if (res.usage && fam) await observe($, fam, { at: now, resolvedId: model })
    return res
  })

  on('classic.StopFailure', async ($, e, next) => {
    const status = statusFromError(e.error)
    const fam = familyOf((await read($, EFFECTIVE)).orchestrator)
    if (status && fam) {
      await observe($, fam, { error: e.error, at: await $.clock.now() })
      await bump($, 'failed')
      const cfg = await cfgOf($)
      const r = await refreshRoute($)
      const then =
        r?.verdict === 'allow' && r.isFallback && r.family
          ? `Next requests use ${LABEL[r.family]}.`
          : cfg.autoFallback
            ? 'No approved fallback is eligible; choose a model in /models.'
            : 'Choose another model in /models, or turn on auto fallback.'
      $.ui.toast(`Claude ${LABEL[fam]}: ${STATUS_TEXT[status]}. ${then}`)
    }
    return next(e)
  })

  // ---- workers ----------------------------------------------------------------

  on('agent.spawn', async ($, e, next) => {
    const cfg = await cfgOf($)
    if (!isEnabled(cfg) || e.fork || e.resume || e.isTeammate || e.workflow) return next(e)
    const running = await liveWorkers($)
    if (e.parentAgentId !== undefined && cfg.maxDepth <= 1) {
      await bump($, 'denied')
      return { deny: 'Model Orchestrator: subagents do not start subagents. Do the work yourself, or report back to the orchestrator.' }
    }
    if (running.length >= cfg.maxParallel) {
      await bump($, 'denied')
      return { deny: `Model Orchestrator: ${running.length} workers are already running (limit ${cfg.maxParallel}). Wait for one to finish.` }
    }

    let r = await routeFor($, 'worker', cfg)
    if (r.verdict === 'ask') r = (await askPaid($, r, `this subagent (${e.description})`)) ? { ...r, verdict: 'allow' } : { ...r, verdict: 'deny' }
    let model = e.model
    if (r.verdict === 'allow' && r.family) {
      model = r.family
      if (r.isFallback) await bump($, 'fallbacks')
    } else {
      // The worker model is not usable; an explicit model on the call passes the same guard.
      const asked = familyOf(e.model)
      const facts = await refreshFacts($)
      if (asked && decide(cfg.billing, asked, facts, await spend($, cfg), await $.clock.now()).verdict !== 'allow') model = undefined
      await bump($, 'denied')
      $.ui.toast(`Worker ${LABEL[r.requested]} not routed: ${r.reason} This subagent runs on the parent's model.`)
    }

    const res = await next({ ...e, model, prompt: e.prompt + WORKER_FOOTER })
    if (res.deny === undefined && res.agentId) {
      const now = await $.clock.now()
      await update($, WORKERS, ws => [...ws, { id: res.agentId!, model: res.model, description: e.description, startedAt: now, state: 'running' as const }].slice(-50))
      await bump($, 'delegations')
      if (r.family && model === r.family && familyOf(res.model) !== r.family)
        $.ui.toast(`The runtime started this worker on ${res.model}, not ${LABEL[r.family]}: a session setting outranks the mod.`)
    }
    return res
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'Model Orchestrator could not check this subagent against your billing policy, so it was not started.' },
  )

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id && (await read($, WORKERS)).some(w => w.id === id && w.state === 'running')) {
      const state = e.reason === 'error' ? ('failed' as const) : ('done' as const)
      await update($, WORKERS, ws => ws.map(w => (w.id === id ? { ...w, state } : w)))
      await update($, CLAIMS, c => Object.fromEntries(Object.entries(c).filter(([, owner]) => owner !== id)))
    }
    return next(e)
  })

  // Two running workers never edit the same file.
  on('tool.call', async ($, e, next) => {
    const id = e.agentId
    const path = e.tool === 'Edit' || e.tool === 'Write' ? e.file_path : e.tool === 'NotebookEdit' ? e.notebook_path : undefined
    if (!id || !path) return next(e)
    const ws = await read($, WORKERS)
    const live = new Set(ws.filter(w => w.state === 'running').map(w => w.id))
    if (!live.has(id)) return next(e)
    let owner: string | undefined
    await update($, CLAIMS, c => {
      owner = c[path] && c[path] !== id && live.has(c[path]) ? c[path] : undefined
      return owner ? c : { ...c, [path]: id }
    })
    return owner
      ? { deny: `Model Orchestrator: another worker is editing ${path}. Leave it, and list it under Open issues for the orchestrator.` }
      : next(e)
  }).catch(($, e, next) => next(e))

  // ---- naming -------------------------------------------------------------------

  on('classic.UserPromptSubmit', async ($, e, next) => {
    const r = await next(e)
    const cfg = await read($, CONFIG)
    if (!cfg || !isEnabled(cfg) || cfg.namingMode !== 'model' || r.sessionTitle || (await read($, TITLED))) return r
    await update($, TITLED, () => true)
    return { ...r, sessionTitle: await nameWithModel($, cfg, e.prompt) }
  })
}
