import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scopeOf } from '@deepseek-ai/dsh-scope'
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

async function mount(adapter: MockAdapter, registry?: unknown): Promise<AgentHarness> {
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
})
