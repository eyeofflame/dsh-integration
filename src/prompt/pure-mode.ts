import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'

import type { TargetPreset } from './store.js'

/** One row of the DSH agent-preset roster, as read by the management route. */
export interface PresetRow {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly broken?: string
}

/** Minimal view of the optional DSH agent-preset registry service. */
export interface PresetRegistryView {
  readonly defaultId: string
  list(): Promise<readonly PresetRow[]>
  composedPreset(ctx: Context): string | undefined
}

/**
 * Read the optional preset registry without declaring a hard injection. The
 * service is absent from unit harnesses and from deployments without presets;
 * those fall back to the original global pure-mode behavior.
 * @param ctx - plugin context that may see the registry.
 * @returns the registry view, or undefined when not mounted.
 */
export function presetRegistryOf(ctx: Context): PresetRegistryView | undefined {
  return (ctx as unknown as { get(name: string, strict?: boolean): unknown })
    .get('agentPresets', false) as PresetRegistryView | undefined
}

/**
 * Read the preset an Agent actually uses. A preset switch takes effect on its
 * next assembly without any state in this plugin.
 * @param ctx - plugin context carrying the optional registry.
 * @param agent - live Agent to inspect.
 * @returns the preset id, or undefined when unknown.
 */
export function presetOfAgent(ctx: Context, agent: Agent): string | undefined {
  try {
    return presetRegistryOf(ctx)?.composedPreset(agent.ctx)
  } catch {
    return undefined
  }
}

/** Shared switch describing which sessions the sidebar prompt replaces. */
export interface PureMode {
  readonly enabled: boolean
  readonly text: string
  /** Preset id, or null when the replacement applies to every preset. */
  readonly targetPreset: TargetPreset
  /**
   * Enable or disable the replacement. Enabling suppresses optional runtime
   * context and denies global tools for the matching agents; agents of other
   * presets keep their tools and injected guidance.
   * @param enabled - whether the replacement applies.
   * @param text - replacement text; required when enabling.
   * @param targetPreset - preset id, `null`/`'all'` for every preset. Omission
   * keeps the current target. Disabling resets the target to every preset.
   */
  set(enabled: boolean, text?: string, targetPreset?: TargetPreset): void
  /** Whether an Agent belongs to the targeted preset while the mode is on. */
  appliesTo(agent: Agent): boolean
  /** Whether one prompt assembly belongs to the targeted preset. */
  appliesToScope(scope: object | undefined): boolean
  /**
   * Record the context names one assembly produced and shadow each with an
   * empty required scoped provider, so `refreshContext()` cannot restore real
   * values at request admission. No-op when the mode is off or the scope does
   * not belong to the target.
   */
  observeContexts(scope: object | undefined, names: readonly string[]): void
  /** Observe state changes so the management route can report the current mode. */
  subscribe(listener: (state: PureMode) => void): () => void
}

interface InitialPureMode {
  readonly enabled: boolean
  readonly text: string
  readonly targetPreset: TargetPreset
}

/**
 * Own the pure-mode switch, its runtime-context suppressors, and the per-agent
 * tool restrictions. The state is published as an optional Cordis service so
 * other plugins can skip their own model-facing injections for affected agents.
 * @param ctx - plugin context owning the prompt service and agent events.
 * @param initial - starting state, normally derived from the saved prompt.
 * @returns the live state object.
 */
export function createPureMode(ctx: Context, initial?: InitialPureMode): PureMode {
  let enabled = initial?.enabled === true
  let text = initial?.text ?? ''
  let targetPreset: TargetPreset = initial?.targetPreset ?? null
  const listeners = new Set<(state: PureMode) => void>()
  const agents = new Set<Agent>()
  const byScope = new Map<object, Agent>()
  const restrictions = new Map<Agent, () => void>()
  const contextSuppressors = new Map<Agent, () => void>()
  const contextShadows = new Map<Agent, () => void>()
  const dynamicShadows = new Map<Agent, Map<string, () => void>>()
  let globalSuppressor: (() => void) | undefined

  /** The working-directory context this plugin blanks for pure-mode agents. */
  const WORKING_DIRECTORY_CONTEXT = 'working-directory:current'
  /** Deployment persona prefix section (DSH exports it as `PERSONA_PREFIX_SECTION`). */
  const PERSONA_PREFIX_SECTION = 'deployment:persona-prefix'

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

  const releaseContext = (agent: Agent): void => {
    const dispose = contextSuppressors.get(agent)
    if (dispose === undefined) return
    contextSuppressors.delete(agent)
    dispose()
  }

  /**
   * Shadow the required `working-directory:current` context with an empty
   * scoped provider. Suppression alone cannot remove it: it is registered as
   * required, and `refreshContext()` restores missing required entries at
   * request admission. The scoped shadow makes admission resolve the name to
   * empty text instead; the assembly waterfall blanks whatever the
   * working-directory listener re-added. Empty sections are dropped when the
   * snapshot renders, so no runtime-context message reaches the model.
   */
  const installWorkingDirectoryShadow = (agent: Agent): (() => void) | undefined => {
    try {
      const prompt = agent.ctx.systemPrompt
      return prompt.context({
        name: WORKING_DIRECTORY_CONTEXT,
        order: prompt.getContextOrder('WORKING_DIRECTORY'),
        required: true,
        interpolate: false,
        text: () => '',
      })
    } catch (error: unknown) {
      ctx.logger.warn(`system-prompt: could not blank the working-directory context: ${messageOf(error)}`)
      return undefined
    }
  }

  /**
   * Shadow the deployment persona prefix without `complete`. A preset persona
   * registered with `complete: true` (the bundled `minimal` preset) is
   * restored after the assembly waterfall and would discard the saved prompt.
   * A same-name scoped shadow wins the merge over the preset scope, so no
   * effective complete section remains and the waterfall substitution stands.
   * The text mirrors the saved prompt, though the waterfall overwrites it.
   */
  const installPersonaShadow = (agent: Agent): (() => void) | undefined => {
    try {
      const prompt = agent.ctx.systemPrompt
      return prompt.section({
        name: PERSONA_PREFIX_SECTION,
        order: prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
        text: () => state.text,
      })
    } catch (error: unknown) {
      ctx.logger.warn(`system-prompt: could not shadow the persona prefix: ${messageOf(error)}`)
      return undefined
    }
  }

  const releaseDynamicShadows = (agent: Agent): void => {
    const installed = dynamicShadows.get(agent)
    if (installed === undefined) return
    dynamicShadows.delete(agent)
    for (const dispose of installed.values()) dispose()
  }

  const installContextShadow = (agent: Agent): void => {
    if (contextShadows.has(agent)) return
    const disposers = [
      installWorkingDirectoryShadow(agent),
      installPersonaShadow(agent),
    ].filter(disposer => disposer !== undefined)
    if (disposers.length === 0) return
    contextShadows.set(agent, () => {
      for (const dispose of disposers) dispose()
    })
  }

  const releaseContextShadow = (agent: Agent): void => {
    const dispose = contextShadows.get(agent)
    if (dispose === undefined) return
    contextShadows.delete(agent)
    dispose()
    releaseDynamicShadows(agent)
  }

  /**
   * Blank every context name observed in one assembly for the matching agent.
   * Required contexts are an open set — the working-directory snapshot and the
   * subagent identity are both registered `required: true` — and
   * `refreshContext()` restores every missing required entry at request
   * admission. Recording the names the waterfall just saw and shadowing each
   * with an empty required scoped provider keeps admission resolution empty no
   * matter which plugins contribute. Attempted names are remembered so a
   * failed shadow (a same-scope duplicate, for example) is not retried.
   */
  const observeContexts = (scope: object | undefined, names: readonly string[]): void => {
    if (!enabled || names.length === 0) return
    const agent = scope === undefined ? undefined : byScope.get(scope)
    if (agent === undefined || !state.appliesTo(agent)) return
    let installed = dynamicShadows.get(agent)
    if (installed === undefined) {
      installed = new Map()
      dynamicShadows.set(agent, installed)
    }
    for (const name of names) {
      if (installed.has(name)) continue
      try {
        const prompt = agent.ctx.systemPrompt
        installed.set(name, prompt.context({
          name,
          order: 0,
          required: true,
          interpolate: false,
          text: () => '',
        }))
      } catch (error: unknown) {
        installed.set(name, () => {})
        ctx.logger.warn(`system-prompt: could not blank the ${JSON.stringify(name)} context: ${messageOf(error)}`)
      }
    }
  }

  const syncGlobalSuppressor = (): void => {
    if (enabled && targetPreset === null) {
      if (globalSuppressor === undefined) globalSuppressor = ctx.systemPrompt.suppressRuntimeContext()
    } else {
      globalSuppressor?.()
      globalSuppressor = undefined
    }
  }

  const state: PureMode = {
    get enabled(): boolean { return enabled },
    get text(): string { return text },
    get targetPreset(): TargetPreset { return targetPreset },
    set(next: boolean, nextText?: string, nextTarget?: TargetPreset): void {
      const shouldEnable = next === true
      const replacement = shouldEnable ? nextText ?? text : ''
      if (shouldEnable && replacement.trim().length === 0) {
        throw new Error('pure mode requires a non-empty prompt')
      }
      const nextTargetPreset = shouldEnable
        ? nextTarget === undefined ? targetPreset : nextTarget
        : null
      enabled = shouldEnable
      text = replacement
      targetPreset = nextTargetPreset
      syncGlobalSuppressor()
      // Personas mirror the saved text, so reinstall the shadows on any change.
      for (const agent of [...contextShadows.keys(), ...dynamicShadows.keys()]) {
        releaseContextShadow(agent)
      }
      for (const agent of agents) sync(agent)
      for (const listener of listeners) listener(state)
    },
    appliesTo(agent: Agent): boolean {
      if (!enabled) return false
      // No registry means no way to tell presets apart: keep the global behavior.
      if (targetPreset === null || presetRegistryOf(ctx) === undefined) return true
      return presetOfAgent(ctx, agent) === targetPreset
    },
    appliesToScope(scope: object | undefined): boolean {
      if (!enabled) return false
      if (targetPreset === null || presetRegistryOf(ctx) === undefined) return true
      if (scope === undefined) return false
      const agent = byScope.get(scope)
      return agent !== undefined && state.appliesTo(agent)
    },
    observeContexts(scope: object | undefined, names: readonly string[]): void {
      observeContexts(scope, names)
    },
    subscribe(listener: (state: PureMode) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  function sync(agent: Agent): void {
    if (state.appliesTo(agent)) {
      restrict(agent)
      if (targetPreset === null) releaseContext(agent)
      else if (!contextSuppressors.has(agent)) {
        try {
          contextSuppressors.set(agent, agent.ctx.systemPrompt.suppressRuntimeContext())
        } catch (error: unknown) {
          ctx.logger.warn(`system-prompt: could not suppress runtime context: ${messageOf(error)}`)
        }
      }
      installContextShadow(agent)
    } else {
      release(agent)
      releaseContext(agent)
      releaseContextShadow(agent)
    }
  }

  syncGlobalSuppressor()

  ctx.on('agent/created', ({ agent }) => {
    agents.add(agent)
    byScope.set(agent, agent)
    sync(agent)
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => {
    release(agent)
    releaseContext(agent)
    releaseContextShadow(agent)
    agents.delete(agent)
    byScope.delete(agent)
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

/**
 * Whether the sidebar replacement affects this Agent, for plugins that inject
 * model-facing messages outside the prompt assembly.
 * @param ctx - plugin context that may see the pure-mode service.
 * @param agent - Agent about to receive an injection.
 * @returns true only while pure mode applies to that Agent.
 */
export function pureModeAppliesTo(ctx: Context, agent: Agent): boolean {
  const state = pureModeOf(ctx)
  if (state === undefined) return false
  // Some harnesses publish a minimal state without the scoped predicate.
  if (typeof state.appliesTo === 'function') return state.appliesTo(agent)
  return state.enabled === true
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
