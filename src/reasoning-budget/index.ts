import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, Message } from '@deepseek-ai/dsh-llm'

export const name = 'dsh-efm-integration-reasoning-budget'
export const inject = ['agents']

export interface Config {
  /** Reasoning characters allowed in one model attempt before it is cancelled; 0 disables the cap. */
  maxStepReasoningChars?: number
  /** Accumulated reasoning characters that trigger the session advisory; 0 disables it. */
  maxSessionReasoningChars?: number
}

interface ReasoningSource {
  readonly kind: 'dsh-efm-integration-reasoning-budget'
  readonly form: 'instructions'
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-efm-integration-reasoning-budget': ReasoningSource & ContextFormed
  }
}

interface AttemptBudget {
  chars: number
  stopped: boolean
}

interface TurnAdvisory {
  turn: number
  warned: boolean
}

const DEFAULT_MAX_STEP_REASONING_CHARS = 32_000
const DEFAULT_MAX_SESSION_REASONING_CHARS = 80_000

/**
 * Stop a single runaway reasoning stream and warn once when accumulated
 * reasoning history is large. The per-attempt cap uses the public
 * `agent/assistant-stream` notification, so it cancels while the model is
 * still thinking. It never changes the selected model or reasoning effort.
 * It also never writes a durable reasoning-projection event: DSH only loads
 * event types in its static persistence catalog, so an out-of-repo projection
 * event would make the Session unloadable after restart.
 * @param ctx - plugin context owning the listeners.
 * @param config - optional thresholds; invalid values fail at load time.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const maxStepReasoningChars = nonNegativeInteger(
    config.maxStepReasoningChars ?? DEFAULT_MAX_STEP_REASONING_CHARS,
    'maxStepReasoningChars',
  )
  const maxSessionReasoningChars = nonNegativeInteger(
    config.maxSessionReasoningChars ?? DEFAULT_MAX_SESSION_REASONING_CHARS,
    'maxSessionReasoningChars',
  )
  const legacy = config as { historyReplay?: unknown; historyKeepRecent?: unknown }
  if (legacy.historyReplay !== undefined || legacy.historyKeepRecent !== undefined) {
    throw new Error(
      'historyReplay/historyKeepRecent are no longer supported: DSH rejects persisted out-of-repo reasoning projection events on reload. Remove these options and run scripts/repair-reasoning-replay.mjs for Sessions created by an earlier version.',
    )
  }

  const attempts = new WeakMap<Agent, AttemptBudget>()
  const advisories = new WeakMap<Agent, TurnAdvisory>()

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame.type === 'start') {
      attempts.set(agent, { chars: 0, stopped: false })
      return
    }
    if (frame.type !== 'chunk' || maxStepReasoningChars === 0) return
    const state = attempts.get(agent)
    if (state === undefined || state.stopped) return
    const chunk = frame.chunk
    if (chunk.type !== 'reasoning-delta') return

    state.chars += chunk.text.length
    if (state.chars <= maxStepReasoningChars) return

    state.stopped = true
    ctx.logger.warn(
      `reasoning-budget: cancelling agent "${agent.id}" attempt after ${state.chars} reasoning characters`,
    )
    agent.cancel(
      { kind: 'hook', reason: `reasoning budget exceeded (${state.chars} characters)` },
      { keepInbox: true },
    )
  })

  ctx.on('agent/pre-step', async (
    { agent, turn, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted || maxSessionReasoningChars === 0) return decision

    const messages = agent.session.deriveMessages()
    const total = reasoningChars(messages)
    if (total <= maxSessionReasoningChars) return decision

    let advisory = advisories.get(agent)
    if (advisory === undefined || advisory.turn !== turn) {
      advisory = { turn, warned: false }
      advisories.set(agent, advisory)
    }
    if (advisory.warned) return decision

    advisory.warned = true
    return {
      ...decision,
      messages: [
        ...decision.messages,
        createUserMessage({
          content: [{
            type: 'text',
            text: [
              '<dsh_efm_integration_reasoning_budget>',
              `Reasoning context is large (${total} characters).`,
              'Do not re-derive earlier conclusions. Act on the evidence already gathered, or state the specific missing fact that blocks you.',
              '</dsh_efm_integration_reasoning_budget>',
            ].join('\n'),
          }],
          source: { kind: 'dsh-efm-integration-reasoning-budget', form: 'instructions' },
        }),
      ],
    }
  })
}

function reasoningChars(messages: readonly Message[]): number {
  let total = 0
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const block of message.content) {
      if (block.type === 'reasoning') total += block.text.length
    }
  }
  return total
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be an integer greater than or equal to 0`)
  }
  return value
}
