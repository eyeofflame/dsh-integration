import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import * as IntegrationPrompt from '../src/prompt/index.js'
import type { PureMode } from '../src/prompt/pure-mode.js'
import { writeStored } from '../src/prompt/store.js'
import { MockAdapter, textResponse } from './support/mock-adapter.js'
import { createAgentHarness, requestText, type AgentHarness } from './support/harness.js'

let previousHome: string | undefined
let home: string | undefined

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  home = await mkdtemp(join(tmpdir(), 'dsh-pure-mode-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (home !== undefined) await rm(home, { recursive: true, force: true })
  home = undefined
})

async function mount(
  adapter: MockAdapter,
  registry?: unknown,
  beforePlugin?: (harness: AgentHarness) => void,
): Promise<AgentHarness> {
  const harness = await createAgentHarness(adapter)
  if (registry !== undefined) {
    (harness.ctx as unknown as { provide(name: string, value: unknown): void })
      .provide('agentPresets', registry)
  }
  harness.ctx.tools.register(defineContentToolFixture({
    name: 'echo',
    description: 'Return a short text.',
    parameters: {},
    async execute() {
      return [{ type: 'text', text: 'ok' }]
    },
  }))
  harness.ctx.provide('webServer', { register: () => () => {} })
  harness.ctx.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) })
  beforePlugin?.(harness)
  await harness.ctx.plugin(IntegrationPrompt)
  return harness
}

function stateOf(harness: AgentHarness): PureMode {
  const state = harness.ctx.get('dshEfmPureMode', false) as PureMode | undefined
  if (state === undefined) throw new Error('pure mode service is not mounted')
  return state
}

function presetRegistry(presetsByAgentId: Map<string, string>): unknown {
  return {
    defaultId: 'standard',
    list: async () => [
      { id: 'standard', name: 'Standard' },
      { id: 'minimal', name: 'Minimal' },
    ],
    composedPreset: (candidate: Context) => {
      const agent = scopeOf(candidate) as Agent | undefined
      return agent === undefined ? undefined : presetsByAgentId.get(agent.id)
    },
  }
}

describe('pure system prompt mode', () => {
  it('sends only the saved prompt and no tools to the model', async () => {
    await writeStored('You are a chat companion. No tools are available.')
    const adapter = new MockAdapter([textResponse('done')])
    const harness = await mount(adapter)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'hello')

    expect(requestText(adapter, 0)).toContain('You are a chat companion. No tools are available.')
    expect(requestText(adapter, 0)).not.toContain('Coding-agent execution contract')
    expect(requestText(adapter, 0)).not.toContain('Current working directory:')
    expect(requestText(adapter, 0)).not.toContain('The following information describes your current session')
    expect(adapter.requests[0]?.tools ?? []).toHaveLength(0)
  })

  it('restores tools for live agents when the replacement is cleared', async () => {
    await writeStored('Chat only.')
    const adapter = new MockAdapter([textResponse('one'), textResponse('two')])
    const harness = await mount(adapter)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'first')
    expect(adapter.requests[0]?.tools ?? []).toHaveLength(0)

    stateOf(harness).set(false)
    await harness.runPrompt(agent, 'second')
    expect((adapter.requests[1]?.tools ?? []).length).toBeGreaterThan(0)
  })

  it('enabling the mode hides tools from agents that already exist', async () => {
    const adapter = new MockAdapter([textResponse('one'), textResponse('two')])
    const harness = await mount(adapter)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'first')
    expect((adapter.requests[0]?.tools ?? []).length).toBeGreaterThan(0)

    stateOf(harness).set(true, 'Late replacement.')
    await harness.runPrompt(agent, 'second')
    expect(adapter.requests[1]?.tools ?? []).toHaveLength(0)
    expect(requestText(adapter, 1)).toContain('Late replacement.')
  })

  it('replaces only the selected preset and leaves other presets untouched', async () => {
    await writeStored('Minimal chat only.', 'minimal')
    const ids = new Map([['minimal-agent', 'minimal'], ['standard-agent', 'standard']])
    const adapter = new MockAdapter([textResponse('one'), textResponse('two')])
    const harness = await mount(adapter, presetRegistry(ids))
    const minimal = await harness.createAgent('minimal-agent')
    const standard = await harness.createAgent('standard-agent')

    expect(stateOf(harness).appliesTo(minimal)).toBe(true)
    expect(stateOf(harness).appliesTo(standard)).toBe(false)
    expect(stateOf(harness).appliesToScope(minimal)).toBe(true)
    expect(stateOf(harness).appliesToScope(standard)).toBe(false)
    expect(stateOf(harness).appliesToScope({})).toBe(false)

    await harness.runPrompt(minimal, 'hello')
    await harness.runPrompt(standard, 'hello')

    expect(requestText(adapter, 0)).toContain('Minimal chat only.')
    expect(requestText(adapter, 0)).not.toContain('Current working directory:')
    expect(requestText(adapter, 0)).not.toContain('The following information describes your current session')
    expect(adapter.requests[0]?.tools ?? []).toHaveLength(0)
    expect(requestText(adapter, 1)).toContain('Coding-agent execution contract')
    expect(requestText(adapter, 1)).toContain('Current working directory:')
    expect((adapter.requests[1]?.tools ?? []).length).toBeGreaterThan(0)
  })

  it('moves the replacement and restores tools when the target preset changes', async () => {
    await writeStored('For minimal.', 'minimal')
    const ids = new Map([['minimal-agent', 'minimal'], ['standard-agent', 'standard']])
    const adapter = new MockAdapter([
      textResponse('one'), textResponse('two'), textResponse('three'), textResponse('four'),
    ])
    const harness = await mount(adapter, presetRegistry(ids))
    const minimal = await harness.createAgent('minimal-agent')
    const standard = await harness.createAgent('standard-agent')

    await harness.runPrompt(minimal, 'first')
    await harness.runPrompt(standard, 'first')
    expect(adapter.requests[0]?.tools ?? []).toHaveLength(0)
    expect((adapter.requests[1]?.tools ?? []).length).toBeGreaterThan(0)

    stateOf(harness).set(true, 'For standard.', 'standard')
    await harness.runPrompt(minimal, 'second')
    await harness.runPrompt(standard, 'second')

    expect(requestText(adapter, 2)).toContain('Coding-agent execution contract')
    expect(requestText(adapter, 2)).toContain('Current working directory:')
    expect((adapter.requests[2]?.tools ?? []).length).toBeGreaterThan(0)
    expect(requestText(adapter, 3)).toContain('For standard.')
    expect(adapter.requests[3]?.tools ?? []).toHaveLength(0)
    // The turn commits the cleared reminder because the first turn retained a
    // snapshot. That earlier committed snapshot stays in history by design —
    // pure mode never rewrites already-committed events.
    expect(requestText(adapter, 3)).toContain('Current runtime context: none')
  })

  it('overrides a complete-prompt persona like the bundled minimal preset', async () => {
    await writeStored('Saved replacement for minimal.', 'minimal')
    const adapter = new MockAdapter([textResponse('done')])
    const registry = {
      defaultId: 'standard',
      list: async () => [{ id: 'standard' }, { id: 'minimal' }],
      composedPreset: () => 'minimal',
    }
    const harness = await mount(adapter, registry)

    // Mint scopes through a fixture plugin so they can address systemPrompt,
    // the way DSH's preset rows and agent scopes do.
    let fixture: Context | undefined
    const fixturePlugin = {
      name: 'pure-mode-fixture',
      inject: ['systemPrompt'],
      apply: (ctx: Context) => { fixture = ctx },
    }
    await (harness.ctx.plugin as unknown as (plugin: unknown) => Promise<unknown>)(fixturePlugin)
    if (fixture === undefined) throw new Error('fixture plugin did not run')

    // Simulate the bundled minimal preset: its persona row registers
    // `deployment:persona-prefix` with `complete: true` in the preset scope,
    // and DSH restores an effective complete section after the waterfall.
    const presetKey = {}
    const presetScope = createScope(fixture, presetKey)
    presetScope.ctx.systemPrompt.section({
      name: 'deployment:persona-prefix',
      order: 0,
      text: 'You are a helpful software engineer assistant.',
      complete: true,
    })

    // An agent scoped under that preset, announced the way DSH announces one.
    const agent = { id: 'minimal-agent', ctx: undefined as unknown as Context }
    const agentScope = createScope(fixture, agent, { parent: presetKey })
    agent.ctx = agentScope.ctx
    ;(harness.ctx.emit as (name: string, payload: unknown) => void)(
      'agent/created', { agent, source: 'startup' },
    )

    const assembly = await harness.ctx.systemPrompt.assemble({ scope: agent })

    expect(assembly.sections).toHaveLength(1)
    expect(assembly.sections[0]?.name).toBe('dsh-efm-integration:system-prompt')
    expect(assembly.sections[0]?.text).toContain('Saved replacement for minimal.')
    expect(assembly.sections[0]?.text).not.toContain('helpful software engineer assistant.')
    expect(assembly.contexts).toHaveLength(0)
  })

  it('blanks required contexts at request admission, not just in the waterfall', async () => {
    await writeStored('Chat only.')
    const adapter = new MockAdapter([textResponse('done')])
    const harness = await mount(adapter)
    // Like DSH's `subagent:identity`, a required context survives suppression
    // and `refreshContext()` restores it when the accepted list lacks it.
    harness.ctx.systemPrompt.context({
      name: 'subagent:identity',
      order: 0,
      required: true,
      interpolate: false,
      text: () => 'You are the root agent. Your name is "lead".',
    })
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'hello')

    const text = requestText(adapter, 0)
    expect(text).toContain('Chat only.')
    expect(text).not.toContain('root agent')
    expect(text).not.toContain('The following information describes your current session')
  })

  it('strips the time-context plugin snapshot from the entering messages', async () => {
    await writeStored('Chat only.')
    const adapter = new MockAdapter([textResponse('done')])
    const harness = await mount(adapter, undefined, harness => {
      // Mimic DSH's time-context plugin: a prepended pre-step listener that
      // appends its snapshot after the rest of the chain has run.
      harness.ctx.on('agent/pre-step', async (_payload, next) => {
        const decision = await next()
        if (decision.kind === 'reject') return decision
        return {
          ...decision,
          messages: [...decision.messages, createUserMessage({
            content: [{ type: 'text', text: 'Time sampled while preparing turn 1, step 1: now.' }],
            source: { kind: 'time-context' } as never,
          })],
        }
      }, { prepend: true })
    })
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'hello')

    const text = requestText(adapter, 0)
    expect(text).toContain('Chat only.')
    expect(text).not.toContain('Time sampled')
  })
})
