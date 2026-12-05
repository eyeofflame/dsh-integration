import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

async function mount(adapter: MockAdapter): Promise<AgentHarness> {
  const harness = await createAgentHarness(adapter)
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

describe('pure system prompt mode', () => {
  it('sends only the saved prompt and no tools to the model', async () => {
    await writeStored('You are a chat companion. No tools are available.')
    const adapter = new MockAdapter([textResponse('done')])
    const harness = await mount(adapter)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'hello')

    expect(requestText(adapter, 0)).toContain('You are a chat companion. No tools are available.')
    expect(requestText(adapter, 0)).not.toContain('Coding-agent execution contract')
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
})
