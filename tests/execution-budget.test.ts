import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it } from 'vitest'

import * as ExecutionBudget from '../src/execution-budget/index.js'
import { createAgentHarness, requestText, type AgentHarness } from './support/harness.js'
import { MockAdapter, textResponse, toolCallResponse } from './support/mock-adapter.js'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

async function registerWriteTool(harness: AgentHarness): Promise<void> {
  harness.ctx.tools.register(defineContentToolFixture({
    name: 'write',
    description: 'Write a file.',
    parameters: {
      path: { type: 'string', required: true, description: 'Target path' },
    },
    async execute() {
      return [{ type: 'text', text: 'written' }]
    },
  }))
}

async function runBudgetedTurn(): Promise<{ agent: Agent; adapter: MockAdapter }> {
  const adapter = new MockAdapter([
    toolCallResponse('w1', 'write', { path: 'a.ts' }),
    toolCallResponse('w2', 'write', { path: 'b.ts' }),
    toolCallResponse('w3', 'write', { path: 'c.ts' }),
    textResponse('done'),
  ])
  const harness = await createAgentHarness(adapter)
  context = harness.ctx
  await harness.ctx.plugin(ExecutionBudget, {
    softStepLimit: 1,
    hardStepLimit: 3,
  })
  await registerWriteTool(harness)
  const agent = await harness.createAgent()
  await harness.runPrompt(agent, 'implement the change')
  return { agent, adapter }
}

describe('execution budget', () => {
  it('steers once at the soft limit and blocks before the hard limit', async () => {
    const { agent, adapter } = await runBudgetedTurn()

    expect(adapter.requests).toHaveLength(3)
    expect(requestText(adapter, 1)).toContain('Execution budget')
    expect(requestText(adapter, 1)).toContain('Stop exploring')

    const end = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)
    expect(end?.type).toBe('turn/end')
    if (end?.type === 'turn/end') expect(end.data.reason.kind).toBe('blocked')
  })

  it('rejects invalid budgets at load time', async () => {
    const harness = await createAgentHarness(new MockAdapter([]))
    context = harness.ctx
    await expect(harness.ctx.plugin(ExecutionBudget, {
      softStepLimit: 5,
      hardStepLimit: 5,
    })).rejects.toThrow('hardStepLimit')
  })
})
