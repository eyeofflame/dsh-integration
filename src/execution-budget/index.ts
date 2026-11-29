import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'

export const name = 'dsh-efm-integration-execution-budget'
export const inject = ['agents']

export interface Config {
  /** Steps after which the agent receives one convergence steer; 0 disables the soft step steer. */
  softStepLimit?: number
  /** Steps after which the next step is refused. */
  hardStepLimit?: number
  /** Minutes after which the agent receives one convergence steer; 0 disables the soft time steer. */
  softTurnMinutes?: number
  /** Minutes after which the next step is refused. */
  hardTurnMinutes?: number
}

interface BudgetSource {
  readonly kind: 'dsh-efm-integration-execution-budget'
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-efm-integration-execution-budget': BudgetSource & ContextFormed
  }
}

interface TurnBudget {
  turn: number
  startedAt: number
  warned: boolean
  finalWarned: boolean
  extended: boolean
}

const DEFAULTS = {
  softStepLimit: 25,
  hardStepLimit: 50,
  softTurnMinutes: 10,
  hardTurnMinutes: 25,
} as const

/**
 * Bound one turn's step count and wall-clock time so a self-verifying model
 * cannot keep exploring indefinitely. The soft limit adds one model-visible
 * convergence message; the last allowed step announces itself; the hard limit
 * refuses the next step. Because DSH claims a step's inbox batch before
 * `agent/pre-step` runs and never restores it on rejection, a hard stop that
 * would discard claimed input instead admits exactly one final step so the
 * operator's message is delivered; any later claimed batch is re-queued and
 * opens the next turn. The budget is checked at step boundaries only, so it
 * never interrupts a running tool.
 * @param ctx - plugin context owning the listener.
 * @param config - optional budget overrides; invalid values fail at load time.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const softStepLimit = nonNegativeInteger(config.softStepLimit ?? DEFAULTS.softStepLimit, 'softStepLimit')
  const hardStepLimit = positiveInteger(config.hardStepLimit ?? DEFAULTS.hardStepLimit, 'hardStepLimit')
  if (softStepLimit > 0 && hardStepLimit <= softStepLimit) {
    throw new Error('hardStepLimit must be greater than softStepLimit')
  }
  const softTurnMinutes = nonNegativeNumber(config.softTurnMinutes ?? DEFAULTS.softTurnMinutes, 'softTurnMinutes')
  const hardTurnMinutes = positiveNumber(config.hardTurnMinutes ?? DEFAULTS.hardTurnMinutes, 'hardTurnMinutes')
  if (softTurnMinutes > 0 && hardTurnMinutes <= softTurnMinutes) {
    throw new Error('hardTurnMinutes must be greater than softTurnMinutes')
  }

  const softTurnMs = softTurnMinutes * 60_000
  const hardTurnMs = hardTurnMinutes * 60_000
  const states = new WeakMap<Agent, TurnBudget>()

  ctx.on('agent/pre-step', async (
    { agent, turn, step, messages, signal },
    next,
  ): Promise<PreStepDecision> => {
    signal.throwIfAborted()
    // A monotonic clock keeps the wall-clock budget immune to system clock jumps.
    const now = performance.now()
    let state = states.get(agent)
    if (state === undefined || state.turn !== turn) {
      state = { turn, startedAt: now, warned: false, finalWarned: false, extended: false }
      states.set(agent, state)
    }
    const elapsedMs = Math.max(0, now - state.startedAt)

    const overSteps = step > hardStepLimit
    const overTime = elapsedMs >= hardTurnMs
    const overHard = overSteps || overTime
    // DSH already claimed these messages; rejecting here would drop them. Admit
    // one final step so pending operator input reaches the model, then stop.
    if (overHard && (messages.length === 0 || state.extended)) {
      const cause = overSteps
        ? `${step - 1} steps used, hardStepLimit ${hardStepLimit}`
        : `${Math.floor(elapsedMs / 60_000)} minutes elapsed, hardTurnMinutes ${hardTurnMinutes}`
      ctx.logger.warn(
        `execution-budget: stopping agent "${agent.id}" turn ${turn} at step ${step} (${cause})`,
      )
      restoreClaimed(agent, messages)
      return { kind: 'reject' }
    }
    if (overHard) state.extended = true

    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision

    const notice = overHard
      ? finalStepNotice(hardStepLimit, hardTurnMinutes)
      : step === hardStepLimit && !state.finalWarned
        ? lastStepNotice(hardStepLimit)
        : !state.warned && (softStepLimit > 0 && step > softStepLimit
          || softTurnMs > 0 && elapsedMs >= softTurnMs)
          ? softNotice(step, elapsedMs, softStepLimit, softTurnMinutes, hardStepLimit, hardTurnMinutes)
          : undefined
    if (notice === undefined) return decision

    state.warned = true
    if (overHard || step === hardStepLimit) state.finalWarned = true
    return {
      ...decision,
      messages: [
        ...decision.messages,
        createUserMessage({
          content: [{ type: 'text', text: notice.text }],
          source: {
            kind: 'dsh-efm-integration-execution-budget',
            form: 'notice',
            summary: notice.summary,
          },
        }),
      ],
    }
  })
}

interface BudgetNotice {
  text: string
  summary: string
}

/**
 * Put a claimed batch back into the inbox before rejecting a step. DSH removes
 * a step's messages from the inbox before `agent/pre-step` runs and never
 * restores them on rejection, so an unrequeued batch is lost to the model and
 * to the transcript. Restored items stay pending as next-step context and are
 * delivered at the start of the next turn. Mirrors the
 * `@deepseek-ai/dsh-goal-round-driver` restore idiom: newest first prepend
 * keeps the original order, and an item that is pending again is left alone.
 * @param agent - agent whose inbox claimed the batch.
 * @param messages - the batch this step would have carried.
 */
function restoreClaimed(agent: Agent, messages: readonly UserMessage[]): void {
  for (const message of [...messages].reverse()) {
    if (agent.inbox.nextStep.some(pending => pending.id === message.id)
      || agent.inbox.nextTurn.some(pending => pending.id === message.id)) continue
    agent.inbox.prepend('next-step', message)
  }
}

function softNotice(
  step: number,
  elapsedMs: number,
  softStepLimit: number,
  softTurnMinutes: number,
  hardStepLimit: number,
  hardTurnMinutes: number,
): BudgetNotice {
  const minutes = Math.floor(elapsedMs / 60_000)
  return {
    text: [
      '<dsh_efm_integration_execution_budget>',
      `Execution budget: this turn has used ${step - 1} steps and ${minutes} minutes `
      + `(soft limit ${renderLimits(softStepLimit, softTurnMinutes)}).`,
      'Stop exploring. Summarize what is established, complete the smallest remaining action, and report any blocker.',
      'Do not start new broad investigations or repeat verification.',
      `The turn is refused after ${renderLimits(hardStepLimit, hardTurnMinutes)}.`,
      '</dsh_efm_integration_execution_budget>',
    ].join('\n'),
    summary: softStepLimit > 0
      ? `execution budget: ${step - 1}/${softStepLimit} steps`
      : `execution budget: ${minutes}/${softTurnMinutes} minutes`,
  }
}

/** Render only the enabled half of one soft or hard pair. */
function renderLimits(steps: number, minutes: number): string {
  const parts: string[] = []
  if (steps > 0) parts.push(`${steps} steps`)
  if (minutes > 0) parts.push(`${minutes} minutes`)
  return parts.join(' / ')
}

function lastStepNotice(hardStepLimit: number): BudgetNotice {
  return {
    text: [
      '<dsh_efm_integration_execution_budget>',
      `Execution budget: this is the last step this turn may run (hard limit ${hardStepLimit} steps).`,
      'Do not start new investigations or long tool chains. Finish with a concrete status: what is done, what remains, and the exact blocker.',
      '</dsh_efm_integration_execution_budget>',
    ].join('\n'),
    summary: `execution budget: last step ${hardStepLimit}/${hardStepLimit}`,
  }
}

function finalStepNotice(hardStepLimit: number, hardTurnMinutes: number): BudgetNotice {
  return {
    text: [
      '<dsh_efm_integration_execution_budget>',
      `Execution budget: this turn reached its hard limit (${hardStepLimit} steps / ${hardTurnMinutes} minutes).`,
      'This is the final step. Do not call more tools and do not start new investigations.',
      'Report what is established, what remains, and the exact blocker so the next turn can continue.',
      '</dsh_efm_integration_execution_budget>',
    ].join('\n'),
    summary: `execution budget: final step (${hardStepLimit} steps / ${hardTurnMinutes} minutes)`,
  }
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${label} must be an integer greater than or equal to 1`)
  }
  return value
}

function nonNegativeInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be an integer greater than or equal to 0`)
  }
  return value
}

function positiveNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive number`)
  }
  return value
}

function nonNegativeNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative number`)
  }
  return value
}
