import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'

import * as ReasoningBudget from '../src/reasoning-budget/index.js'
import { createAgentHarness, requestText } from './support/harness.js'
import {
  MockAdapter,
  reasoningAndTextResponse,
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
    expect(agent.session.snapshotEvents().some(
      event => String(event.type) === 'dsh-efm-integration/reasoning-replay',
    )).toBe(false)
  })

  it('rejects the removed durable history-replay options', async () => {
    const harness = await createAgentHarness(new MockAdapter([]))
    context = harness.ctx

    await expect(harness.ctx.plugin(ReasoningBudget, {
      historyReplay: 'omit',
    } as never)).rejects.toThrow('historyReplay/historyKeepRecent are no longer supported')
  })
})
