// Native Interface: the indicator band, the /models pane and its usage view,
// drawn from each surface's own element table.
import { atom, read, type EngineInterface, type RenderInput } from 'claude-code'

import type { Config, Facts, Family, PresetId, Role } from '../../types'
import { decide } from '../core/entitlements'
import { FAMILIES, LABEL, PRESET_IDS, PRESET_LABEL, ROLE_LABEL, ROLE_OPTIONS, ROLES } from '../core/models'
import { fmt, premium, total } from '../core/usage'

// State refs: the scan reads them only from this file's own atom() calls.
const FACTS = atom({ plugin: 'model-orchestrator', key: 'facts' } as const, null, { shape: 'facts-1' })
const ROUTE = atom({ plugin: 'model-orchestrator', key: 'route' } as const, null, { shape: 'route-1' })
const USAGE = atom({ plugin: 'model-orchestrator', key: 'usage' } as const, null, { shape: 'usage-1' })
const WORKERS = atom({ plugin: 'model-orchestrator', key: 'workers' } as const, [], { shape: 'workers-1' })
const EFFECTIVE = atom({ plugin: 'model-orchestrator', key: 'effective' } as const, {})
const VIEW = atom({ plugin: 'model-orchestrator', key: 'view' } as const, 'models')
const SCOPE = atom({ plugin: 'model-orchestrator', key: 'scope' } as const, 'global')
const NOTICE = atom({ plugin: 'model-orchestrator', key: 'notice' } as const, null)

export type Actions = {
  open: () => void
  setPreset: (p: PresetId) => void
  setRole: (role: Role, f: Family) => void
  setPolicy: (v: string) => void
  setStrategy: (v: string) => void
  toggleFallback: () => void
  toggleApproved: (f: Family) => void
  setScope: (s: 'global' | 'project') => void
  setView: (v: 'models' | 'usage') => void
  reset: () => void
}


const POLICY_LABEL: Record<string, string> = {
  'subscription-only': 'Subscription only',
  ask: 'Ask before paid usage',
  'allow-paid': 'Allow paid usage',
}

const BILLING_LABEL: Record<Facts['billing'], string> = {
  subscription: 'Subscription',
  api: 'API billing',
  cloud: 'Cloud provider',
  unknown: 'Billing unknown',
}

const shortModel = (id: string | undefined) => (id ? id.replace(/^claude-/, '') : 'unknown')

export async function band($: EngineInterface, e: RenderInput<'AbovePrompt'>, cfg: Config, a: Actions) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const facts = await read($, FACTS)
  const route = await read($, ROUTE)
  const running = (await read($, WORKERS)).filter(w => w.state === 'running')
  if (cfg.preset === 'standard')
    return (
      <Box>
        <Text dimColor>Model Orchestrator off (Standard Claude) </Text>
        <Button key="models" plain label="[models]" onPress={a.open} />
      </Box>
    )
  const now = await $.clock.now()
  const mark = (role: Role) => {
    if (!facts) return ''
    const f = role === 'orchestrator' && route?.family ? route.family : cfg.roles[role]
    return decide(cfg.billing, f, facts, { limitUsd: cfg.spendLimitUsd }, now).verdict === 'allow' ? '' : '!'
  }
  const native = (await read($, EFFECTIVE)).nativePick
  const orch = route?.family ?? cfg.roles.orchestrator
  return (
    <Box>
      <Text dimColor>
        Orchestrator {native ? `${shortModel(native)} (your /model pick)` : LABEL[orch]}
        {native ? '' : mark('orchestrator')}
        {route?.isFallback ? ' (fallback)' : ''}, Worker {LABEL[cfg.roles.worker]}
        {mark('worker')}
        {running.length ? ` x${running.length}` : ''}, Naming {cfg.namingMode === 'local' ? 'local' : LABEL[cfg.roles.naming] + mark('naming')} · {facts ? BILLING_LABEL[facts.billing] : '…'} · {POLICY_LABEL[cfg.billing]}{' '}
      </Text>
      <Button key="models" plain label="[models]" onPress={a.open} />
    </Box>
  )
}

export async function pane($: EngineInterface, e: RenderInput<'Pane'>, cfg: Config, a: Actions) {
  const { Box, Text, Button, Select } = $.ui.resolve(e)
  const facts = await read($, FACTS)
  const route = await read($, ROUTE)
  const eff = await read($, EFFECTIVE)
  const which = await read($, VIEW)
  const where = await read($, SCOPE)
  const note = await read($, NOTICE)
  const now = await $.clock.now()

  if (e.props.placement === 'widget')
    return (
      <Box flexDirection="column">
        <Text>{PRESET_LABEL[cfg.preset]}</Text>
        <Text dimColor>
          {LABEL[route?.family ?? cfg.roles.orchestrator]} / {LABEL[cfg.roles.worker]} / {cfg.namingMode === 'local' ? 'local' : LABEL[cfg.roles.naming]}
        </Text>
      </Box>
    )

  const tabs = (
    <Box gap={1}>
      <Button key="tab-models" variant={which === 'models' ? 'primary' : 'secondary'} label="Models" onPress={() => a.setView('models')} />
      <Button key="tab-usage" variant={which === 'usage' ? 'primary' : 'secondary'} label="Usage" onPress={() => a.setView('usage')} />
    </Box>
  )
  if (which === 'usage')
    return (
      <Box flexDirection="column" gap={1}>
        {tabs}
        {await usageView($, e)}
      </Box>
    )

  const section = (title: string, children: unknown) => (
    <Box flexDirection="column" gap={1}>
      <Text bold>{title}</Text>
      {children as never}
    </Box>
  )

  // One picker per row, with a dim line under it only when something is off.
  const roleRow = (role: Role) => {
    const d = facts ? decide(cfg.billing, cfg.roles[role], facts, { limitUsd: cfg.spendLimitUsd }, now) : undefined
    const ran = role === 'orchestrator' ? (eff.nativePick ?? eff.orchestrator) : role === 'naming' ? eff.naming : undefined
    const line =
      role === 'orchestrator' && eff.nativePick
        ? `Paused: you picked ${shortModel(eff.nativePick)} in /model`
        : d && d.verdict === 'deny'
          ? `Not routed: ${d.reason}`
          : d && d.verdict === 'ask'
            ? 'Asks before first use'
            : ran
              ? `Last ran ${shortModel(ran)}`
              : undefined
    return (
      <Box flexDirection="column">
        <Select
          key={`role-${role}`}
          label={`${ROLE_LABEL[role]}  `}
          value={cfg.roles[role]}
          options={ROLE_OPTIONS[role].map(f => ({ value: f, label: `Claude ${LABEL[f]}` }))}
          onSelect={(v: string) => a.setRole(role, v as Family)}
        />
        {line && <Text dimColor>{line}</Text>}
      </Box>
    )
  }
  const windows = facts?.windows.map(w => `${w.kind.replace('_', ' ')} ${w.percentUsed}%`).join(' · ')

  return (
    <Box flexDirection="column" gap={1} paddingX={1}>
      {tabs}
      {facts && (
        <Text dimColor>
          {BILLING_LABEL[facts.billing]}
          {windows ? `  ·  ${windows}` : ''}
        </Text>
      )}
      {section(
        'Models',
        cfg.preset === 'standard' ? <Text dimColor>Orchestration is off. Claude Code runs as usual.</Text> : ROLES.map(roleRow),
      )}
      {section(
        'Behaviour',
        <Box flexDirection="column" gap={1}>
          <Select
            key="preset"
            label="Preset  "
            value={cfg.preset}
            options={PRESET_IDS.map(p => ({ value: p, label: PRESET_LABEL[p] }))}
            onSelect={(v: string) => a.setPreset(v as PresetId)}
          />
          <Select
            key="strategy"
            label="Strategy  "
            value={cfg.strategy}
            options={['conservative', 'balanced', 'aggressive', 'adaptive'].map(v => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1) }))}
            onSelect={(v: string) => a.setStrategy(v)}
          />
          <Select
            key="policy"
            label="Billing  "
            value={cfg.billing}
            options={Object.entries(POLICY_LABEL).map(([value, l]) => ({ value, label: l }))}
            onSelect={(v: string) => a.setPolicy(v)}
          />
          <Select
            key="fallback"
            label="Fallback  "
            value={cfg.autoFallback ? 'on' : 'off'}
            options={[
              { value: 'off', label: 'Off' },
              { value: 'on', label: 'On' },
            ]}
            onSelect={(v: string) => {
              if ((v === 'on') !== cfg.autoFallback) a.toggleFallback()
            }}
          />
          {cfg.autoFallback && (
            <Box flexWrap="wrap" columnGap={2}>
              {FAMILIES.map(f => (
                <Button key={`fb-${f}`} plain onPress={() => a.toggleApproved(f)}>
                  {cfg.approvedFallbacks.includes(f) ? `[x] ${LABEL[f]}` : `[ ] ${LABEL[f]}`}
                </Button>
              ))}
            </Box>
          )}
          <Select
            key="scope"
            label="Save to  "
            value={where}
            options={[
              { value: 'global', label: 'All projects' },
              { value: 'project', label: 'This project' },
            ]}
            onSelect={(v: string) => a.setScope(v as 'global' | 'project')}
          />
        </Box>,
      )}
      {await workerRows($, e)}
      <Box gap={1}>
        <Button key="reset" label="Reset" onPress={a.reset} />
        <Button key="off" label={cfg.preset === 'standard' ? 'Turn on' : 'Turn off'} onPress={() => a.setPreset(cfg.preset === 'standard' ? 'balanced' : 'standard')} />
      </Box>
      {note && <Text color="warning">{note}</Text>}
    </Box>
  )
}

/** A chip in the prompt footer, beside the model chip: a click opens /models. */
export async function chip($: EngineInterface, e: RenderInput<'SessionMode'>, cfg: Config, a: Actions, engine: unknown) {
  const { Box, Button, Text } = $.ui.resolve(e)
  const route = await read($, ROUTE)
  const eff = await read($, EFFECTIVE)
  const facts = await read($, FACTS)
  const now = await $.clock.now()
  const ok = (f: Family) => !facts || decide(cfg.billing, f, facts, { limitUsd: cfg.spendLimitUsd }, now).verdict === 'allow'
  const orch = route?.family ?? cfg.roles.orchestrator
  const text =
    cfg.preset === 'standard'
      ? 'Orchestrator off'
      : [
          eff.nativePick ? shortModel(eff.nativePick) : `${LABEL[orch]}${ok(orch) ? '' : '!'}`,
          `${LABEL[cfg.roles.worker]}${ok(cfg.roles.worker) ? '' : '!'}`,
          cfg.namingMode === 'local' ? 'local' : `${LABEL[cfg.roles.naming]}${ok(cfg.roles.naming) ? '' : '!'}`,
        ].join(' / ')
  return (
    <Box>
      <Button key="orchestrator-chip" plain onPress={a.open}>
        <Text dimColor>{text}</Text>
      </Button>
      <Text> </Text>
      {engine as never}
    </Box>
  )
}

async function workerRows($: EngineInterface, e: RenderInput) {
  const { Box, Text } = $.ui.resolve(e)
  const list = (await read($, WORKERS)).slice(-6)
  if (!list.length) return null
  return (
    <Box flexDirection="column">
      <Text bold>Workers</Text>
      {list.map(w => (
        <Text dimColor={w.state !== 'running'}>
          {w.state.padEnd(8)}
          {shortModel(w.model).padEnd(18)}
          {w.description.slice(0, 40)}
        </Text>
      ))}
    </Box>
  )
}

async function usageView($: EngineInterface, e: RenderInput) {
  const { Box, Text } = $.ui.resolve(e)
  const u = await read($, USAGE)
  const ws = await read($, WORKERS)
  const facts = await read($, FACTS)
  let usd: number | undefined
  try {
    usd = (await $.session.usage()).cost?.usd
  } catch {}
  if (!u) return <Text dimColor>No requests yet.</Text>
  const now = await $.clock.now()
  const t = total(u)
  const line = (name: string, x: { input: number; output: number; cacheRead: number; cacheWrite: number; requests: number }) =>
    `${name.padEnd(13)}${fmt(x.input).padStart(8)}${fmt(x.output).padStart(8)}${fmt(x.cacheRead).padStart(9)}${fmt(x.cacheWrite).padStart(9)}${String(x.requests).padStart(6)}`
  return (
    <Box flexDirection="column">
      <Text bold>Provider-reported tokens (this session)</Text>
      <Box flexDirection="column" overflowX="scroll">
        <Text dimColor>{`${''.padEnd(13)}${'input'.padStart(8)}${'output'.padStart(8)}${'cache rd'.padStart(9)}${'cache wr'.padStart(9)}${'reqs'.padStart(6)}`}</Text>
        {(['orchestrator', 'worker', 'naming', 'other'] as const).map(r => <Text>{line(r, u.byRole[r])}</Text>)}
        {Object.entries(u.byFamily).map(([f, x]) => <Text dimColor>{line(f, x)}</Text>)}
        <Text>{line('total', t)}</Text>
      </Box>
      <Text>
        Premium (Fable+Opus) tokens: {fmt(premium(u))} · Delegations: {u.delegations} · Running: {ws.filter(w => w.state === 'running').length} · Done: {ws.filter(w => w.state === 'done').length} · Failed: {ws.filter(w => w.state === 'failed').length + u.failed}
      </Text>
      <Text>
        Requests the guard held back: {u.denied} · Fallbacks: {u.fallbacks} · Session: {Math.round((now - u.startedAt) / 60000)} min
      </Text>
      <Text bold>Estimates and what isn't exposed</Text>
      <Text dimColor>
        API-equivalent cost (Claude Code's local list-price estimate, not a charge): {usd === undefined ? 'not available' : `$${usd.toFixed(2)}`}
      </Text>
      <Text dimColor>
        Subscription windows (provider): {facts?.windows.length ? facts.windows.map(w => `${w.kind} ${w.percentUsed}%`).join(', ') : 'none reported'}
      </Text>
      <Text dimColor>Verified paid usage, promotional usage, credit balances: not exposed to mods, so not shown.</Text>
      <Text dimColor>Savings: not measured. No baseline comparison has been run.</Text>
    </Box>
  )
}
