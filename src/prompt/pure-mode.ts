import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'

/** Shared switch describing whether the sidebar prompt replaces every model input. */
export interface PureMode {
  readonly enabled: boolean
  readonly text: string
  /**
   * Enable or disable the replacement. Enabling suppresses optional runtime
   * context and denies global tools for every live and future agent.
   * @param enabled - whether the replacement applies.
   * @param text - replacement text; required when enabling.
   */
  set(enabled: boolean, text?: string): void
  /** Observe state changes so the management route can report the current mode. */
  subscribe(listener: (state: PureMode) => void): () => void
}

interface InitialPureMode {
  readonly enabled: boolean
  readonly text: string
}

/**
 * Own the pure-mode switch, its runtime-context suppressor, and the per-agent
 * tool restrictions. The state is published as an optional Cordis service so
 * other plugins can skip their own model-facing injections.
 * @param ctx - plugin context owning the prompt service and agent events.
 * @param initial - starting state, normally derived from the saved prompt.
 * @returns the live state object.
 */
export function createPureMode(ctx: Context, initial?: InitialPureMode): PureMode {
  let enabled = initial?.enabled === true
  let text = initial?.text ?? ''
  const listeners = new Set<(state: PureMode) => void>()
  const agents = new Set<Agent>()
  const restrictions = new Map<Agent, () => void>()
  let suppressRuntimeContext: (() => void) | undefined

  const restrict = (agent: Agent): void => {
    if (restrictions.has(agent)) return
    try {
      restrictions.set(agent, agent.ctx.tools.restrict({ allow: [] }))
    } catch (error: unknown) {
      ctx.logger.warn(`system-prompt: could not hide tools for an agent: ${messageOf(error)}`)
    }
  }

  const release = (agent: Agent): void => {
    const dispose = restrictions.get(agent)
    if (dispose === undefined) return
    restrictions.delete(agent)
    dispose()
  }

  if (enabled) {
    suppressRuntimeContext = ctx.systemPrompt.suppressRuntimeContext()
  }

  const state: PureMode = {
    get enabled(): boolean { return enabled },
    get text(): string { return text },
    set(next: boolean, nextText?: string): void {
      const shouldEnable = next === true
      const replacement = shouldEnable ? nextText ?? text : ''
      if (shouldEnable && replacement.trim().length === 0) {
        throw new Error('pure mode requires a non-empty prompt')
      }
      if (shouldEnable && !enabled) {
        suppressRuntimeContext = ctx.systemPrompt.suppressRuntimeContext()
      } else if (!shouldEnable && enabled) {
        suppressRuntimeContext?.()
        suppressRuntimeContext = undefined
      }
      enabled = shouldEnable
      text = replacement
      if (enabled) {
        for (const agent of agents) restrict(agent)
      } else {
        for (const agent of [...restrictions.keys()]) release(agent)
      }
      for (const listener of listeners) listener(state)
    },
    subscribe(listener: (state: PureMode) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  ctx.on('agent/created', ({ agent }) => {
    agents.add(agent)
    if (enabled) restrict(agent)
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => {
    release(agent)
    agents.delete(agent)
  })

  ctx.provide('dshEfmPureMode', state)
  return state
}

/**
 * Read the optional pure-mode service without declaring an injection.
 * @param ctx - plugin context that may be downstream of the prompt plugin.
 * @returns the shared state when the prompt plugin is mounted.
 */
export function pureModeOf(ctx: Context): PureMode | undefined {
  return ctx.get('dshEfmPureMode', false) as PureMode | undefined
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
