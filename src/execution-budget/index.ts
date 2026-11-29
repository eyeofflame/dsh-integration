import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'

export const name = 'dsh-efm-integration-execution-budget'
export const inject = ['agents']

export interface Config {
  /** Steps after which the agent receives one convergence steer. */
  softStepLimit?: number
  /** Steps after which the next step is refused. */
  hardStepLimit?: number
  /** Minutes after which the agent receives one convergence steer. */
  softTurnMinutes?: number
  /** Minutes after which the next step is refused. */
  hardTurnMinutes?: number
}

interface BudgetSource {
  readonly kind: 'dsh-efm-integration-execution-budget'
  readonly form: 'instructions'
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
 * convergence message; the hard limit refuses the next step. The budget is
 * checked at step boundaries only, so it never interrupts a running tool.
 * @param ctx - plugin context owning the listener.
 * @param config - optional budget overrides; invalid values fail at load time.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const softStepLimit = positiveInteger(config.softStepLimit ?? DEFAULTS.softStepLimit, 'softStepLimit')
  const hardStepLimit = positiveInteger(config.hardStepLimit ?? DEFAULTS.hardStepLimit, 'hardStepLimit')
  if (hardStepLimit <= softStepLimit) {
    throw new Error('hardStepLimit must be greater than softStepLimit')
  }
  const softTurnMinutes = positiveNumber(config.softTurnMinutes ?? DEFAULTS.softTurnMinutes, 'softTurnMinutes')
  const hardTurnMinutes = positiveNumber(config.hardTurnMinutes ?? DEFAULTS.hardTurnMinutes, 'hardTurnMinutes')
  if (hardTurnMinutes <= softTurnMinutes) {
    throw new Error('hardTurnMinutes must be greater than softTurnMinutes')
  }

  const softTurnMs = softTurnMinutes * 60_000
  const hardTurnMs = hardTurnMinutes * 60_000
  const states = new WeakMap<Agent, TurnBudget>()

  ctx.on('agent/pre-step', async (
    { agent, turn, step, signal },
    next,
  ): Promise<PreStepDecision> => {
    if (signal.aborted) return { kind: 'reject' }
    const now = Date.now()
    let state = states.get(agent)
    if (state === undefined || state.turn !== turn) {
      state = { turn, startedAt: now, warned: false }
      states.set(agent, state)
    }
    const elapsedMs = now - state.startedAt

    if (step > hardStepLimit || elapsedMs >= hardTurnMs) {
      ctx.logger.warn(
        `execution-budget: stopping agent "${agent.id}" turn ${turn} at step ${step} `
        + `after ${Math.floor(elapsedMs / 60_000)} minutes`,
      )
      return { kind: 'reject' }
    }

    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    if (state.warned || (step <= softStepLimit && elapsedMs < softTurnMs)) return decision

    state.warned = true
    return {
      ...decision,
      messages: [
        ...decision.messages,
        createUserMessage({
          content: [{
            type: 'text',
            text: [
              '<dsh_efm_integration_execution_budget>',
              `Execution budget: this turn has used ${step - 1} steps and ${Math.floor(elapsedMs / 60_000)} minutes `
              + `(soft limit ${softStepLimit} steps / ${softTurnMinutes} minutes).`,
              'Stop exploring. Summarize what is established, complete the smallest remaining action, and report any blocker.',
              'Do not start new broad investigations or repeat verification.',
              '</dsh_efm_integration_execution_budget>',
            ].join('\n'),
          }],
          source: { kind: 'dsh-efm-integration-execution-budget', form: 'instructions' },
        }),
      ],
    }
  })
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${label} must be an integer greater than or equal to 1`)
  }
  return value
}

function positiveNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive number`)
  }
  return value
}
