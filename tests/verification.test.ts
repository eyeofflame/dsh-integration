import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it } from 'vitest'

import * as IntegrationVerification from '../src/verification/index.js'
import { createAgentHarness, requestText, type AgentHarness } from './support/harness.js'
import { MockAdapter, textResponse, toolCallResponse } from './support/mock-adapter.js'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

async function registerTools(harness: AgentHarness): Promise<void> {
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
  harness.ctx.tools.register(defineContentToolFixture({
    name: 'pwsh',
    description: 'Run a PowerShell command.',
    parameters: {
      command: { type: 'string', required: true, description: 'Command to run' },
    },
    async execute() {
      return [{ type: 'text', text: 'ok' }]
    },
  }))
}

async function runSequence(adapter: MockAdapter): Promise<{ harness: AgentHarness; agent: Agent }> {
  const harness = await createAgentHarness(adapter)
  context = harness.ctx
  await harness.ctx.plugin(IntegrationVerification)
  await registerTools(harness)
  const agent = await harness.createAgent()
  await harness.runPrompt(agent, 'implement the change')
  return { harness, agent }
}

describe('integration verification gate', () => {
  it('steers once when files were modified without a successful verification command', async () => {
    const adapter = new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      textResponse('done'),
      textResponse('verification required'),
    ])

    await runSequence(adapter)

    expect(adapter.requests).toHaveLength(3)
    expect(requestText(adapter, 2)).toContain('Verification gate')
    expect(requestText(adapter, 2)).toContain('edited files')
  })

  it('does not steer while pure mode is enabled', async () => {
    const adapter = new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      textResponse('done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    harness.ctx.provide('dshEfmPureMode', { enabled: true, text: 'Chat only.' })
    await harness.ctx.plugin(IntegrationVerification)
    await registerTools(harness)
    const agent = await harness.createAgent()

    await harness.runPrompt(agent, 'implement the change')

    expect(adapter.requests).toHaveLength(2)
    expect(requestText(adapter, 1)).not.toContain('Verification gate')
  })

  it('does not steer after a successful test command', async () => {
    const adapter = new MockAdapter([
      toolCallResponse('w1', 'write', { path: 'src/a.ts' }),
      toolCallResponse('t1', 'pwsh', { command: 'pnpm test' }),
      textResponse('done'),
    ])

    await runSequence(adapter)

    expect(adapter.requests).toHaveLength(3)
  })
})
