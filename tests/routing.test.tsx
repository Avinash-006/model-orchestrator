// Integration: the loaded mod's hooks against the engine's test kit. Each
// `on(...)` here stands for the engine beneath the mod; no model is called.
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

type World = {
  kind?: string
  windows?: { kind: string; percentUsed: number }[]
  attest?: Record<string, string>
  allowed?: string[]
  options?: Record<string, unknown>
  identity?: () => object
}

// The account the session reports. With no org or email the account key is the sign-in kind.
function world(on: On, w: World = {}) {
  const kind = w.kind ?? 'claude.ai'
  mock.clock(on, { now: 1_000_000 })
  mock.store(on, w.attest ? { [`attest:${kind}`]: w.attest } : {})
  on('command.register', () => ({ value: { command: 'models' } }) as never)
  on('session.identity', () => ({ value: w.identity?.() ?? { kind, isVerified: false } }) as never)
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, percent: 5, apiUsage: null }, rateLimits: w.windows ?? [{ kind: 'five_hour', percentUsed: 10 }] } }) as never)
  on('settings.read', () => ({ value: w.allowed ? { availableModels: w.allowed } : {} }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('session.model', () => ({ value: 'claude-opus-test' }) as never)
  on('session.root', () => ({ value: '/repo' }) as never)
  on('config.list', () => ({ value: [] }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

// The engine fills the spawn's other fields (tool_use_id, provider, ...), as for the Agent tool.
const spawn = ($: any, args: object): Promise<{ model?: string; deny?: string }> => $.agent.spawn(args)
const start = ($: any) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

function spawnSpy(on: On) {
  const seen: { model?: string; prompt: string }[] = []
  on('agent.spawn', (_, e) => {
    seen.push({ model: e.model, prompt: e.prompt })
    return { model: e.model ?? 'parent-model', agentId: `w${seen.length}` }
  })
  return seen
}

test('worker subagents run on the selected worker model, with the summary contract', async ($, on) => {
  world(on, { attest: { opus: 'included', sonnet: 'included', haiku: 'included' } })
  const seen = spawnSpy(on)
  await start($)
  const r = await spawn($, { prompt: 'Fix the failing test in a.ts', description: 'fix test' })
  expect(r.model).toBe('sonnet')
  expect(seen[0]?.model).toBe('sonnet')
  expect(seen[0]?.prompt).toContain('Changes (file: what changed)')
})

test('workers route with nothing confirmed: no plan gating', async ($, on) => {
  world(on)
  const seen = spawnSpy(on)
  await start($)
  await spawn($, { prompt: 'x', description: 'x', model: 'fable' })
  expect(seen[0]?.model).toBe('sonnet')
})

test('API billing under subscription-only never routes a worker', async ($, on) => {
  world(on, { kind: 'api-key', windows: [], attest: { sonnet: 'included' } })
  const seen = spawnSpy(on)
  await start($)
  await spawn($, { prompt: 'x', description: 'x' })
  expect(seen[0]?.model).toBeUndefined()
})

test('nested delegation and the parallel limit are refused', async ($, on) => {
  world(on, { attest: { sonnet: 'included' } })
  const seen = spawnSpy(on)
  await start($)
  for (let i = 0; i < 4; i++) await spawn($, { prompt: `t${i}`, description: `t${i}` })
  const fifth = await spawn($, { prompt: 't5', description: 't5' })
  expect(fifth.deny).toContain('already running')
  const nested = await spawn($, { prompt: 'n', description: 'n', parentAgentId: 'w1' })
  expect(nested.deny).toBeDefined()
  expect(seen.length).toBe(4)
})

test('two parallel workers cannot edit the same file', async ($, on) => {
  world(on, { attest: { sonnet: 'included' } })
  spawnSpy(on)
  on('tool.call', () => ({ result: {} }) as never)
  await start($)
  await spawn($, { prompt: 'a', description: 'a' })
  await spawn($, { prompt: 'b', description: 'b' })
  const first = await ($ as any).tool.call({ tool: 'Edit', file_path: '/repo/x.ts', old_string: 'a', new_string: 'b', agentId: 'w1' } as never)
  const second = await ($ as any).tool.call({ tool: 'Edit', file_path: '/repo/x.ts', old_string: 'a', new_string: 'c', agentId: 'w2' } as never)
  expect((first as { deny?: string }).deny).toBeUndefined()
  expect(String((second as { deny?: string; text?: string }).deny ?? (second as { text?: string }).text)).toContain('another worker')
})

test('the native /model picker: a model the organization restricts is refused', async ($, on) => {
  world(on, { allowed: ['sonnet', 'haiku'] })
  on('classic.PreModelSwitch', () => ({}))
  await start($)
  const r = await $.classic.PreModelSwitch({
    from_model: 'claude-sonnet-test',
    to_model: 'claude-opus-test',
    requested_model: 'opus',
    source: 'picker',
    context_tokens: 0,
    prompt_cache_warm: false,
    cache_ttl: '5m',
    estimated_cache_write_usd: 0,
    pricing: 'default',
  } as never)
  expect(r.permissionDecision).toBe('deny')
})

test('the native picker rejects unverified Fable under Subscription only', async ($, on) => {
  world(on)
  on('classic.PreModelSwitch', () => ({}))
  await start($)
  const r = await $.classic.PreModelSwitch({
    from_model: 'claude-opus-test',
    to_model: 'claude-fable-test',
    requested_model: 'fable',
    source: 'picker',
    context_tokens: 0,
    prompt_cache_warm: false,
    cache_ttl: '5m',
    estimated_cache_write_usd: 0,
    pricing: 'default',
  } as never)
  expect(r.permissionDecision).toBe('deny')
  expect(r.permissionDecisionReason).toContain('unverified')
})

test('unverified Fable cannot reach the provider through a worker override or stale promotion', async ($, on) => {
  world(on, { attest: { fable: 'promotional' } })
  const asked: string[] = []
  on('turn.step', async function* (_, e) {
    asked.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  await start($)
  const step = async () => {
    const it = $.turn.step({ turnId: 'w', index: 0, model: 'claude-fable-test', messageCount: 1, agentId: 'w9' })
    return (await it.next()).value
  }
  expect((await step() as { answer?: string })?.answer).toContain('unverified')
  expect(asked).toEqual([])
  await ($ as any).command.run({ command: 'models', args: 'fable promotional' })
  await step()
  expect(asked).toEqual(['claude-fable-test'])
  await ($ as any).command.run({ command: 'models', args: 'fable clear' })
  expect((await step() as { answer?: string })?.answer).toContain('unverified')
  expect(asked).toEqual(['claude-fable-test'])
})

test('the orchestrator step is rewritten to the chosen model only when eligible', async ($, on) => {
  world(on, { allowed: ['sonnet', 'haiku'] })
  const asked: string[] = []
  on('turn.step', async function* (_, e) {
    asked.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: e.model } } as never
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await start($)
  // Balanced preset: orchestrator Opus, which the organization restricts -> the native model runs as is.
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-sonnet-test', messageCount: 1 })) {
  }
  expect(asked[0]).toBe('claude-sonnet-test')
})

test('the orchestrator step runs on Opus once Opus is confirmed included', async ($, on) => {
  world(on, { attest: { opus: 'included' } })
  const asked: string[] = []
  on('turn.step', async function* (_, e) {
    asked.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  await start($)
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-sonnet-test', messageCount: 1 })) {
  }
  // A subagent's step is left to agent.spawn's choice.
  for await (const _ of $.turn.step({ turnId: 'u', index: 0, model: 'claude-haiku-test', messageCount: 1, agentId: 'w9' })) {
  }
  expect(asked).toEqual(['opus', 'claude-haiku-test'])
})


for (const surface of ['terminal', 'desktop'] as const) {
  test(`the /models pane and indicator draw on ${surface}`, async ($, on) => {
    world(on, { attest: { opus: 'included', sonnet: 'included' } })
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)
      return <Text>engine</Text>
    })
    await start($)
    const ui = await $.ui.mount({
      plugin: 'model-orchestrator',
      surface,
      component: 'Pane',
      requestId: 'model-orchestrator',
      props: { title: 'Models', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
    } as never)
    expect(await ui.find({ type: 'Select', key: 'role-worker' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Subscription/ })).toBeDefined()
    await ui.press({ key: 'tab-usage' })
    expect(await ui.find({ type: 'Text', text: /not measured/ })).toBeDefined()
    await ui.unmount()

    const bandUi = await $.ui.mount({ plugin: 'model-orchestrator', surface, component: 'AbovePrompt', props: { hasSurvey: false, bodyColumns: 100 } } as never)
    expect((await bandUi.find({ type: 'Text', text: /Orchestrator Opus/ }))?.text).toContain('Worker Sonnet')
    await bandUi.unmount()
  })
}

const PANE = { plugin: 'model-orchestrator', component: 'Pane', requestId: 'model-orchestrator', props: { title: 'Models', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } }


test('a provider error mid-session stops routing there, or falls back when approved', async ($, on) => {
  world(on, { attest: { opus: 'included', sonnet: 'included' } })
  const asked: string[] = []
  on('turn.step', async function* (_, e) {
    asked.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null } as never
  })
  on('classic.StopFailure', () => ({}))
  await start($)
  const step = async (i: number) => {
    for await (const _ of $.turn.step({ turnId: 't', index: i, model: 'claude-sonnet-test', messageCount: 1 })) {
    }
  }
  await step(0)
  await $.classic.StopFailure({ error: 'model_not_found' } as never)
  await step(1)
  expect(asked).toEqual(['opus', 'claude-sonnet-test'])
})

test('a Sonnet pick in the native /model picker pauses the orchestrator reroute', async ($, on) => {
  world(on, { attest: { opus: 'included' } })
  const asked: string[] = []
  on('turn.step', async function* (_, e) {
    asked.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null } as never
  })
  on('classic.PostModelSwitch', () => ({}))
  await start($)
  await $.classic.PostModelSwitch({ from_model: 'claude-opus-test', to_model: 'claude-sonnet-test', requested_model: 'sonnet', source: 'picker' } as never)
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: 'claude-sonnet-test', messageCount: 1 })) {
  }
  expect(asked).toEqual(['claude-sonnet-test'])
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the footer chip sits beside the engine's mode labels on ${surface}`, async ($, on) => {
    world(on, { attest: { opus: 'included' } })
    on('ui.render', ($, e) => {
      const { Text } = $.ui.resolve(e)
      return <Text>plan mode</Text>
    })
    await start($)
    const ui = await $.ui.mount({ plugin: 'model-orchestrator', surface, component: 'SessionMode', props: { modes: ['plan mode'] } } as never)
    expect((await ui.find({ type: 'Text', text: /Opus \/ Sonnet \/ Haiku/ }))?.text).toBe('Opus / Sonnet / Haiku')
    expect(await ui.find({ type: 'Text', text: /plan mode/ })).toBeDefined()
    await ui.press({ key: 'orchestrator-chip' })
    await ui.unmount()
  })
}

test('the orchestrator is published as an entry in the model menu', async ($, on) => {
  world(on)
  const env: Record<string, string | undefined> = {}
  on('env.set', (_, e: any) => {
    env[e.name] = e.value
    return { value: {} } as never
  })
  await start($)
  expect(env).toEqual({
    ANTHROPIC_CUSTOM_MODEL_OPTION: 'opus',
    ANTHROPIC_CUSTOM_MODEL_OPTION_NAME: 'Orchestrator · Opus',
    ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION: 'Workers Sonnet · Naming Haiku · Model Orchestrator',
  })
})
