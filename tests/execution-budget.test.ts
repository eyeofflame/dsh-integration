import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as ExecutionBudget from '../src/execution-budget/index.js'
import { createAgentHarness, requestText, type AgentHarness } from './support/harness.js'
import { MockAdapter, textResponse, toolCallResponse } from './support/mock-adapter.js'

let context: Context | undefined

afterEach(async () => {
  vi.useRealTimers()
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

/** Register a tool that advances the faked monotonic clock by `advanceMs`. */
async function registerClockTool(harness: AgentHarness, advanceMs: number): Promise<void> {
  harness.ctx.tools.register(defineContentToolFixture({
    name: 'wait',
    description: 'Advance the test clock.',
    parameters: {
      ms: { type: 'number', required: true, description: 'Ignored; the fixture owns the delta' },
    },
    async execute() {
      vi.advanceTimersByTime(advanceMs)
      return [{ type: 'text', text: 'waited' }]
    },
  }))
}

/** Register a tool that steers its `note` argument in as an operator message. */
async function registerSteerTool(harness: AgentHarness): Promise<void> {
  harness.ctx.tools.register(defineContentToolFixture({
    name: 'steer',
    description: 'Queue an operator message for the next step.',
    parameters: {
      note: { type: 'string', required: true, description: 'Operator message text' },
    },
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error('steer tool requires an agent')
      exec.agent.steer(createUserMessage({
        content: [{ type: 'text', text: args.note }],
        source: { kind: 'user' },
      }))
      return [{ type: 'text', text: 'steered' }]
    },
  }))
}

/** Text of the messages currently waiting as next-step input. */
function pendingStepTexts(agent: Agent): string[] {
  return agent.inbox.nextStep.flatMap(message => message.content
    .filter(block => block.type === 'text')
    .map(block => (block.type === 'text' ? block.text : '')))
}

function useFakeClock(): void {
  vi.useFakeTimers({ toFake: ['performance'] })
}

function turnEnds(agent: Agent): string[] {
  return agent.session.snapshotEvents()
    .filter(event => event.type === 'turn/end')
    .map(event => (event.type === 'turn/end' ? event.data.reason.kind : 'unknown'))
}

function budgetMessages(agent: Agent): number {
  return agent.session.snapshotEvents().filter(event => event.type === 'user/message'
    && event.data.source.kind === 'dsh-efm-integration-execution-budget').length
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
  it('steers once at the soft limit, announces the last step, and blocks after the hard limit', async () => {
    const { agent, adapter } = await runBudgetedTurn()

    expect(adapter.requests).toHaveLength(3)
    expect(requestText(adapter, 1)).toContain('Execution budget')
    expect(requestText(adapter, 1)).toContain('Stop exploring')
    expect(requestText(adapter, 1)).toContain('refused after 3 steps')
    expect(requestText(adapter, 2)).toContain('last step this turn may run')
    expect(turnEnds(agent)).toEqual(['blocked'])
  })

  it('keeps the soft steer out of the next turn and reuses the account', async () => {
    const adapter = new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'a.ts' }),
      toolCallResponse('w2', 'write', { path: 'b.ts' }),
      toolCallResponse('w3', 'write', { path: 'c.ts' }),
      textResponse('done'),
      textResponse('second turn'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ExecutionBudget, { softStepLimit: 1, hardStepLimit: 3 })
    await registerWriteTool(harness)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'first')
    await harness.runPrompt(agent, 'second')

    expect(turnEnds(agent)).toEqual(['blocked', 'completed'])
    expect(budgetMessages(agent)).toBe(2)
    expect(requestText(adapter, 3)).toContain('second')
  })

  it('warns once at the soft time limit', async () => {
    useFakeClock()
    const adapter = new MockAdapter([
      toolCallResponse('w1', 'wait', { ms: 1 }),
      textResponse('done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ExecutionBudget, {
      softTurnMinutes: 10,
      hardTurnMinutes: 25,
      softStepLimit: 0,
      hardStepLimit: 50,
    })
    await registerClockTool(harness, 11 * 60_000)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'slow turn')

    expect(adapter.requests).toHaveLength(2)
    expect(requestText(adapter, 1)).toContain('Execution budget')
    expect(requestText(adapter, 1)).toContain('11 minutes')
    expect(requestText(adapter, 1)).toContain('25 minutes')
    expect(turnEnds(agent)).toEqual(['completed'])
  })

  it('blocks once the hard time limit passes', async () => {
    useFakeClock()
    const adapter = new MockAdapter([toolCallResponse('w1', 'wait', { ms: 1 })])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ExecutionBudget, {
      softTurnMinutes: 5,
      hardTurnMinutes: 10,
      softStepLimit: 0,
      hardStepLimit: 50,
    })
    await registerClockTool(harness, 11 * 60_000)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'slow turn')

    expect(adapter.requests).toHaveLength(1)
    expect(turnEnds(agent)).toEqual(['blocked'])
  })

  it('admits one final step so operator input is not dropped at the hard limit', async () => {
    const note = 'also check the archive route'
    const adapter = new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'a.ts' }),
      toolCallResponse('w2', 'steer', { note }),
      toolCallResponse('w3', 'write', { path: 'b.ts' }),
      textResponse('unused'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ExecutionBudget, { softStepLimit: 1, hardStepLimit: 2 })
    await registerWriteTool(harness)
    await registerSteerTool(harness)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'implement the change')

    expect(adapter.requests).toHaveLength(3)
    expect(requestText(adapter, 2)).toContain(note)
    expect(requestText(adapter, 2)).toContain('reached its hard limit')
    const delivered = agent.session.snapshotEvents()
      .some(event => event.type === 'user/message'
        && JSON.stringify(event.data).includes(note))
    expect(delivered).toBe(true)
    expect(turnEnds(agent)).toEqual(['blocked'])
  })

  it('re-queues input claimed after the one-shot final step', async () => {
    const adapter = new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'a.ts' }),
      toolCallResponse('s2', 'steer', { note: 'queued in the last allowed step' }),
      toolCallResponse('s3', 'steer', { note: 'queued in the final step' }),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ExecutionBudget, { softStepLimit: 1, hardStepLimit: 2 })
    await registerWriteTool(harness)
    await registerSteerTool(harness)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'implement the change')

    // Step 2 is the last allowed step, step 3 the one-shot extension. Step 4
    // is refused, and its claimed batch must survive in the inbox.
    expect(adapter.requests).toHaveLength(3)
    expect(turnEnds(agent)).toEqual(['blocked'])
    expect(pendingStepTexts(agent)).toEqual(['queued in the final step'])

    adapter.enqueue(textResponse('next turn'))
    await harness.runPrompt(agent, 'anything else')

    expect(pendingStepTexts(agent)).toEqual([])
    expect(requestText(adapter, 3)).toContain('queued in the final step')
  })

  it('accepts a disabled soft step or time steer', async () => {
    const harness = await createAgentHarness(new MockAdapter([]))
    context = harness.ctx
    await expect(harness.ctx.plugin(ExecutionBudget, {
      softStepLimit: 0,
      softTurnMinutes: 0,
      hardStepLimit: 4,
      hardTurnMinutes: 8,
    })).resolves.toBeDefined()
  })

  it('rejects invalid budgets at load time', async () => {
    const harness = await createAgentHarness(new MockAdapter([]))
    context = harness.ctx
    await expect(harness.ctx.plugin(ExecutionBudget, {
      softStepLimit: 5,
      hardStepLimit: 5,
    })).rejects.toThrow('hardStepLimit')
    await expect(harness.ctx.plugin(ExecutionBudget, {
      softTurnMinutes: 10,
      hardTurnMinutes: 10,
    })).rejects.toThrow('hardTurnMinutes')
    await expect(harness.ctx.plugin(ExecutionBudget, {
      softStepLimit: -1,
    })).rejects.toThrow('softStepLimit')
  })
})
