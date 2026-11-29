import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as ReasoningBudget from '../src/reasoning-budget/index.js'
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

function advisoryCount(agent: Agent): number {
  return agent.session.snapshotEvents().filter(event => event.type === 'user/message'
    && event.data.source.kind === 'dsh-efm-integration-reasoning-budget').length
}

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

  it('ends the turn as an aborted hook without leaving orphan tool calls', async () => {
    const adapter = new MockAdapter([
      reasoningAndToolCallResponse('x'.repeat(200), 'call-1', 'write', { path: 'a.ts' }),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ReasoningBudget, { maxStepReasoningChars: 50 })
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'think and act')

    const events = agent.session.snapshotEvents()
    const end = events.filter(event => event.type === 'turn/end').at(-1)
    expect(end?.type === 'turn/end' && end.data.reason).toMatchObject({
      kind: 'aborted',
      reason: { kind: 'hook' },
    })
    const toolCalls = events.filter(event => event.type === 'assistant/message')
      .flatMap(event => (event.type === 'assistant/message' ? event.data.message.content : []))
      .filter(block => block.type === 'tool-call')
    expect(toolCalls).toEqual([])
    expect(events.some(event => event.type === 'tool/result')).toBe(false)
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
    expect(agent.session.snapshotEvents().some(
      event => String(event.type) === 'dsh-efm-integration/reasoning-replay',
    )).toBe(false)
  })

  it('does not repeat the advisory while the reasoning total is unchanged', async () => {
    const adapter = new MockAdapter([
      reasoningAndTextResponse('r'.repeat(120), 'first done'),
      textResponse('second done'),
      textResponse('third done'),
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
    await harness.runPrompt(agent, 'third')

    expect(adapter.requests).toHaveLength(3)
    expect(advisoryCount(agent)).toBe(1)
  })

  it('re-arms the advisory after meaningful reasoning growth', async () => {
    const adapter = new MockAdapter([
      reasoningAndTextResponse('r'.repeat(120), 'first done'),
      textResponse('second done'),
      reasoningAndTextResponse('s'.repeat(120), 'third done'),
      textResponse('fourth done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ReasoningBudget, {
      maxStepReasoningChars: 1_000,
      maxSessionReasoningChars: 50,
    })
    const agent = await harness.createAgent()

    for (const prompt of ['first', 'second', 'third', 'fourth']) {
      await harness.runPrompt(agent, prompt)
    }

    expect(advisoryCount(agent)).toBe(2)
  })

  it('disables the per-attempt cap when the limit is zero', async () => {
    const adapter = new MockAdapter([reasoningAndTextResponse('x'.repeat(40_000), 'done')])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(ReasoningBudget, { maxStepReasoningChars: 0 })
    const agent = await harness.createAgent()
    const cancel = vi.spyOn(agent, 'cancel')

    await harness.runPrompt(agent, 'think for a long time')

    expect(cancel).not.toHaveBeenCalled()
    const end = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)
    expect(end?.type === 'turn/end' && end.data.reason.kind).toBe('completed')
  })

  it('rejects the removed durable history-replay options', async () => {
    const harness = await createAgentHarness(new MockAdapter([]))
    context = harness.ctx

    await expect(harness.ctx.plugin(ReasoningBudget, {
      historyReplay: 'omit',
    } as never)).rejects.toThrow('historyReplay/historyKeepRecent are no longer supported')
  })
})
