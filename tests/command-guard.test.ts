import type { Context } from '@deepseek-ai/cordis'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it } from 'vitest'

import * as CommandGuard from '../src/command-guard/index.js'
import { createAgentHarness, requestText, type AgentHarness } from './support/harness.js'
import { MockAdapter, textResponse, toolCallResponse } from './support/mock-adapter.js'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

async function registerBash(harness: AgentHarness, counter: { calls: number }): Promise<void> {
  harness.ctx.tools.register(defineContentToolFixture({
    name: 'bash',
    description: 'Run a shell command.',
    parameters: {
      command: { type: 'string', required: true, description: 'Command' },
      run_in_background: { type: 'boolean', description: 'Run in background' },
    },
    async execute() {
      counter.calls += 1
      return [{ type: 'text', text: 'executed' }]
    },
  }))
}

describe('command guard', () => {
  it('denies sleep waits and filesystem-root scans before execution', async () => {
    const counter = { calls: 0 }
    const adapter = new MockAdapter([
      toolCallResponse('c1', 'bash', { command: 'sleep 900' }),
      toolCallResponse('c2', 'bash', { command: 'find / -name secret' }),
      toolCallResponse('c3', 'bash', { command: 'dir /s C:\\' }),
      toolCallResponse('c4', 'bash', { command: 'ls' }),
      textResponse('done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(CommandGuard)
    await registerBash(harness, counter)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'inspect the project')

    expect(counter.calls).toBe(1)
    expect(requestText(adapter, 1)).toContain('run_in_background')
    expect(requestText(adapter, 2)).toContain('narrow the path')
  })

  it('allows a long sleep when it is explicitly backgrounded', async () => {
    const counter = { calls: 0 }
    const adapter = new MockAdapter([
      toolCallResponse('c1', 'bash', { command: 'sleep 900', run_in_background: true }),
      textResponse('done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(CommandGuard)
    await registerBash(harness, counter)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'wait in the background')

    expect(counter.calls).toBe(1)
  })
})
