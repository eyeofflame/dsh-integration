import type { Context } from '@deepseek-ai/cordis'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as ReasoningBudget from '../src/reasoning-budget/index.js'
import { REASONING_OMITTED } from '../src/reasoning-budget/replay-projection.js'
import { createAgentHarness, requestText } from './support/harness.js'
import {
  MockAdapter,
  reasoningAndTextResponse,
  reasoningAndToolCallResponse,
  reasoningResponse,
  textResponse,
} from './support/mock-adapter.js'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('reasoning budget', () => {
  it('cancels one runaway reasoning stream at the per-step cap', async () => {
    const adapter = new MockAdapter([reasoningResponse('x'.repeat(200))])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ReasoningBudget, { maxStepReasoningChars: 50 })
    const agent = await harness.createAgent()
    const cancel = vi.spyOn(agent, 'cancel')

    await harness.runPrompt(agent, 'think about this')

    expect(adapter.requests).toHaveLength(1)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(cancel.mock.calls[0]?.[0]).toMatchObject({ kind: 'hook' })
    expect(cancel.mock.calls[0]?.[1]).toMatchObject({ keepInbox: true })
    expect(agent.model.current()?.reasoningEffort).toBeUndefined()
  })

  it('steers one advisory when accumulated reasoning exceeds the session threshold', async () => {
    const adapter = new MockAdapter([
      reasoningAndTextResponse('r'.repeat(120), 'first done'),
      textResponse('second done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ReasoningBudget, {
      maxStepReasoningChars: 1_000,
      maxSessionReasoningChars: 50,
    })
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'first')
    await harness.runPrompt(agent, 'second')

    expect(adapter.requests).toHaveLength(2)
    expect(requestText(adapter, 1)).toContain('Reasoning context is large')
    expect(requestText(adapter, 1)).toContain('Act on the evidence already gathered')
    expect(agent.model.current()?.reasoningEffort).toBeUndefined()
  })

  it('omits older historical reasoning while keeping the latest reasoning and tool calls', async () => {
    const adapter = new MockAdapter([
      reasoningAndToolCallResponse('a'.repeat(100), 'r1', 'write', { path: 'a.ts' }),
      reasoningAndToolCallResponse('b'.repeat(100), 'r2', 'write', { path: 'b.ts' }),
      reasoningAndTextResponse('c'.repeat(100), 'done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ReasoningBudget, {
      maxStepReasoningChars: 10_000,
      maxSessionReasoningChars: 50,
      historyReplay: 'omit',
      historyKeepRecent: 1,
    })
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
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'implement the change')

    expect(adapter.requests).toHaveLength(3)
    const assistants = adapter.requests[2]?.messages.filter(message => message.role === 'assistant') ?? []
    expect(assistants).toHaveLength(2)
    expect(assistants[0]?.content.find(block => block.type === 'reasoning')).toMatchObject({
      type: 'reasoning',
      text: REASONING_OMITTED,
    })
    expect(assistants[1]?.content.find(block => block.type === 'reasoning')).toMatchObject({
      type: 'reasoning',
      text: 'b'.repeat(100),
    })
    expect(assistants[0]?.content.some(block => block.type === 'tool-call')).toBe(true)
    expect(agent.session.snapshotEvents().filter(
      event => event.type === 'dsh-efm-integration/reasoning-replay',
    )).toHaveLength(1)
  })
})
