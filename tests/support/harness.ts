import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
  type AgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

import { MockAdapter } from './mock-adapter.js'

export interface AgentHarness {
  readonly ctx: Context
  readonly driver: AgentLoopTestHarness
  readonly adapter: MockAdapter
  createAgent(id?: string): Promise<Agent>
  runPrompt(agent: Agent, text: string): Promise<void>
}

export async function createAgentHarness(adapter: MockAdapter): Promise<AgentHarness> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  const driver = await mountAgentLoopTestHarness(ctx)
  ctx.llm.registerAdapter(['mock'], adapter)

  return {
    ctx,
    driver,
    adapter,
    createAgent: (id = 'test-agent') => driver.create(
      brandString<SessionId>(id),
      { provider: 'mock', model: 'mock' },
    ),
    runPrompt: async (agent, text) => {
      agent.followup(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user' },
      }))
      await waitForIdle(ctx, agent)
    },
  }
}

export function requestText(adapter: MockAdapter, requestIndex: number): string {
  return requestMessages(adapter, requestIndex)
    .flatMap(message => message.content)
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')
}

export function requestMessages(adapter: MockAdapter, requestIndex: number): GenerateOptions['messages'] {
  const request = adapter.requests[requestIndex]
  if (request === undefined) throw new Error(`missing request ${requestIndex}`)
  return request.messages
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise(resolve => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject !== agent || status !== 'idle') return
      dispose()
      resolve()
    })
  })
}
