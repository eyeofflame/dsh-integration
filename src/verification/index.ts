import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { PostToolDecision, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { pureModeAppliesTo } from '../prompt/pure-mode.js'

export const name = 'dsh-efm-integration-verification'
export const inject = ['agents']

export interface Config {
  /** Successful tool names that count as workspace mutations. */
  mutationTools?: string[]
  /** JavaScript regular expression matched against successful shell command text. */
  verificationCommandPattern?: string
  /** Maximum corrective steers emitted for one turn. */
  maxRemindersPerTurn?: number
}

interface VerificationSource {
  readonly kind: 'dsh-efm-integration-verification'
  readonly form: 'instructions'
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-efm-integration-verification': VerificationSource & ContextFormed
  }
}

interface TurnState {
  turn: number
  mutations: number
  verificationPassed: boolean
  reminders: number
}

const DEFAULT_MUTATION_TOOLS = [
  'write',
  'edit',
  'apply_patch',
  'str_replace_editor',
]

const DEFAULT_VERIFICATION_PATTERN = String.raw`(?:^|[\s;&|])(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|typecheck|check|lint|build)\b|(?:^|[\s;&|])(?:pytest|vitest|jest|cargo\s+test|go\s+test|dotnet\s+test|mvn\s+test|gradle\w*\s+test)\b`

const SHELL_TOOLS = new Set(['bash', 'pwsh'])

export function apply(ctx: Context, config: Config = {}): void {
  const mutationTools = new Set(config.mutationTools ?? DEFAULT_MUTATION_TOOLS)
  const verificationPattern = new RegExp(
    config.verificationCommandPattern ?? DEFAULT_VERIFICATION_PATTERN,
    'i',
  )
  const maxReminders = config.maxRemindersPerTurn ?? 1
  if (!Number.isInteger(maxReminders) || maxReminders < 1) {
    throw new Error('maxRemindersPerTurn must be an integer greater than or equal to 1')
  }

  const states = new WeakMap<Agent, TurnState>()

  const stateFor = (agent: Agent, turn: number): TurnState => {
    const existing = states.get(agent)
    if (existing?.turn === turn) return existing
    const next: TurnState = {
      turn,
      mutations: 0,
      verificationPassed: false,
      reminders: 0,
    }
    states.set(agent, next)
    return next
  }

  ctx.on('agent/pre-step', ({ agent, turn }, next) => {
    stateFor(agent, turn)
    return next()
  })

  ctx.on('tools/post-execute', async (
    exec: ToolExecution,
    result: Readonly<ToolExecutionResult>,
    next: () => Promise<PostToolDecision>,
  ): Promise<PostToolDecision> => {
    const decision = await next()
    if (exec.agent === undefined || exec.parent !== undefined || result.isError) return decision

    const state = stateFor(exec.agent, currentTurn(ctx, exec.agent))
    if (mutationTools.has(exec.name)) {
      state.mutations += 1
      return decision
    }
    if (SHELL_TOOLS.has(exec.name)) {
      const command = commandFrom(exec.arguments)
      if (command !== undefined && verificationPattern.test(command)) {
        state.verificationPassed = true
      }
    }
    return decision
  })

  ctx.on('agent/turn-stopping', ({ agent, turn }) => {
    if (pureModeAppliesTo(ctx, agent)) return
    const state = states.get(agent)
    if (state === undefined || state.turn !== turn) return
    if (state.mutations === 0 || state.verificationPassed || state.reminders >= maxReminders) return

    state.reminders += 1
    agent.steer(createUserMessage({
      content: [{
        type: 'text',
        text: [
          '<dsh_efm_integration_verification_gate>',
          `Verification gate: this turn edited files (${state.mutations} successful mutation tool call${state.mutations === 1 ? '' : 's'}) but did not record a successful verification command.`,
          'Run the narrowest relevant test, typecheck, lint, or build before claiming completion. If execution is impossible or inappropriate for this change, explicitly state what remains unverified and why.',
          '</dsh_efm_integration_verification_gate>',
        ].join('\n'),
      }],
      source: { kind: 'dsh-efm-integration-verification', form: 'instructions' },
    }))
  })
}

function currentTurn(ctx: Context, agent: Agent): number {
  return ctx.agents.turnBoundaryOf(agent.session).lastTurn
}

function commandFrom(argumentsValue: unknown): string | undefined {
  if (typeof argumentsValue !== 'object' || argumentsValue === null || Array.isArray(argumentsValue)) {
    return undefined
  }
  const command = (argumentsValue as { command?: unknown }).command
  return typeof command === 'string' ? command : undefined
}
