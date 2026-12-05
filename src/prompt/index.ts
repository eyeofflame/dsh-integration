import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'

import { MAX_BODY_BYTES, messageOf, readJson, sameOrigin, writeJson, writeText } from './http.js'
import { createPureMode, presetRegistryOf, type PresetRow, type PureMode } from './pure-mode.js'
import {
  clearStored,
  MAX_PROMPT_BYTES,
  readStored,
  validatePromptText,
  validateTargetPreset,
  writeStored,
} from './store.js'

export const name = 'dsh-efm-integration-prompt'
export const inject = ['systemPrompt', 'webServer', 'connection']

export interface Config {
  /**
   * Complete system prompt text. When set, the model receives exactly this
   * text instead of DSH's assembled prompt plus the bundle's execution contract.
   */
  prompt?: string
  /**
   * Path to a UTF-8 file whose contents become the complete system prompt.
   * Mutually exclusive with `prompt`.
   */
  promptFile?: string
}

const ROUTE = '/plugins/dsh-efm-integration/system-prompt'
const CONFIRM_HEADER = 'x-dsh-efm-integration-confirm'
const CONFIRM_VALUE = 'SYSTEM_PROMPT_CHANGE'
/** Message source kind of DSH's time-context plugin snapshots. */
const TIME_CONTEXT_SOURCE = 'time-context'

const CONTRACT = `
# Coding-agent execution contract

## Act

- Act first. For a clear task, make the first tool call before writing a plan or narrating intent.
- Plan only when the work has multiple dependent steps or meaningful risk.
- Inspect the repository before making assumptions. Ground claims in files, command output, tests, or other verifiable evidence.
- Keep working autonomously within the user's authorization until the task is genuinely handled, blocked, or requires a user-owned decision.

## Stop

- Stop when evidence is sufficient. Do not re-derive a conclusion you already established.
- Keep simple tasks within a small tool budget. If two attempts fail, report the blocker instead of exploring further.
- Use one verification pass. Do not repeat an identical command or re-read a file without a new reason.
- Do not claim work is complete without verification evidence. If verification is impossible, state exactly what remains unverified.

## Work

- Prefer narrow searches and targeted reads over broad file dumps or filesystem-root scans.
- Use the purpose-built file tools when available. Use shell commands for execution, inspection that has no dedicated tool, and operations that genuinely need a shell.
- Preserve existing user changes. Do not revert or overwrite unrelated work.
- Make the smallest coherent change and follow existing project conventions.
- When a skill trigger matches, load and follow that skill before acting on the task.
- Treat skill metadata as routing information, not as the workflow itself. Read the complete selected skill body and only the references it requires.
- Prefer the narrowest MCP tool surface. Start from server instructions, then load only the tools required for the current task.
- Inspect tool errors before retrying. Change the approach or arguments instead of repeating an identical failing call.
- Final response: outcome, verification evidence, and residual risk.
`.trim()

/**
 * Add the coding-agent execution contract to the system prompt, or replace the
 * whole system prompt when `prompt` or `promptFile` is configured. A sidebar
 * saved prompt replaces the prompt of its target agent preset: the assembly
 * waterfall substitutes it for matching agents, suppresses their optional
 * runtime context, and denies their tools. The "all presets" target keeps the
 * original global behavior. Deployment configuration still wins and makes the
 * sidebar read-only.
 * @param ctx - plugin context carrying the prompt, web server, and connection seams.
 * @param config - optional complete replacement; invalid input fails at load.
 */
export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const configured = await resolveReplacement(config)
  const lockedByConfig = configured !== undefined
  let savedText = ''
  let savedTarget = null as ReturnType<typeof validateTargetPreset>
  if (!lockedByConfig) {
    try {
      const saved = await readStored()
      savedText = saved?.text ?? ''
      savedTarget = saved?.targetPreset ?? null
    } catch (error: unknown) {
      ctx.logger.warn(`system-prompt: ignoring unreadable saved prompt: ${messageOf(error)}`)
    }
  }
  const pure: PureMode = createPureMode(ctx, lockedByConfig
    ? undefined
    : { enabled: savedText.length > 0, text: savedText, targetPreset: savedTarget })

  if (configured !== undefined) {
    ctx.systemPrompt.section({
      name: 'dsh-efm-integration:complete',
      order: 0,
      text: configured,
      interpolate: false,
      complete: true,
    })
  } else {
    ctx.systemPrompt.section({
      name: 'dsh-efm-integration:contract',
      order: 900,
      text: CONTRACT,
    })
  }

  if (!lockedByConfig) {
    ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      const result = await next()
      if (!pure.appliesToScope(context.scope)) return result
      // Pure mode sends no runtime context at all. The working-directory
      // listener re-adds its required snapshot after `next()`, so blank the
      // whole list here; the observed names are shadowed with empty required
      // providers so `refreshContext()` cannot restore real values at request
      // admission.
      pure.observeContexts(context.scope, result.contexts.map(entry => entry.name))
      return {
        ...result,
        contexts: [],
        sections: [{
          name: 'dsh-efm-integration:system-prompt',
          text: pure.text,
          interpolate: false,
        }],
      }
    }, { prepend: true })

    // The time-context plugin appends its per-step timestamp as an entering
    // user message from a prepended pre-step listener, which the prompt
    // assembly never sees. Registering prepended as well (after it, so this
    // listener runs first) puts its message inside this `next()` result, where
    // it can be stripped before the step is entered.
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      const decision = await next()
      if (decision.kind === 'reject' || !pure.appliesTo(agent)) return decision
      const messages = decision.messages.filter(message => (
        (message.source as { kind: string }).kind !== TIME_CONTEXT_SOURCE
      ))
      return messages.length === decision.messages.length
        ? decision
        : { ...decision, messages }
    }, { prepend: true })
  }

  const snapshot = async () => {
    const presets = await presetOptions(ctx)
    const source = lockedByConfig ? 'config' : pure.enabled ? 'custom' : 'default'
    const text = lockedByConfig ? configured ?? '' : pure.enabled ? pure.text : CONTRACT
    return {
      source,
      lockedByConfig,
      text,
      length: Buffer.byteLength(text, 'utf8'),
      pureMode: pure.enabled,
      targetPreset: pure.targetPreset,
      presets,
      defaultPresetId: presetRegistryOf(ctx)?.defaultId ?? '',
      targetPresetAvailable: pure.targetPreset === null
        || presets.some(preset => preset.id === pure.targetPreset),
      maxPromptBytes: MAX_PROMPT_BYTES,
    }
  }

  let queue: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task)
    queue = run.catch(() => {})
    return run
  }

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const admission = ctx.connection.admit(req)
    if ('rejection' in admission) {
      writeText(res, admission.rejection, admission.rejection === 401 ? 'unauthorized' : 'forbidden')
      return
    }
    if (admission.peer.principal.kind !== 'owner') {
      writeText(res, 403, 'owner access required')
      return
    }
    if (req.method === 'GET') {
      writeJson(res, 200, await snapshot())
      return
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST')
      writeJson(res, 405, { error: 'method not allowed' })
      return
    }
    if (!sameOrigin(req)) {
      writeJson(res, 403, { error: 'cross-origin request refused' })
      return
    }
    if (lockedByConfig) {
      writeJson(res, 403, { error: 'prompt is locked by cordis.patch.yml' })
      return
    }
    if (req.headers[CONFIRM_HEADER] !== CONFIRM_VALUE) {
      writeJson(res, 400, { error: 'explicit system prompt change confirmation required' })
      return
    }
    const body = await readJson(req)
    if (body === undefined) {
      writeJson(res, 400, { error: `request body must be JSON of at most ${MAX_BODY_BYTES} bytes` })
      return
    }

    const action = body['action']
    if (action === 'save') {
      let text: string
      let targetPreset: ReturnType<typeof validateTargetPreset>
      try {
        text = validatePromptText(body['text'])
        targetPreset = validateTargetPreset(body['targetPreset'])
      } catch (error: unknown) {
        writeJson(res, 400, { error: messageOf(error) })
        return
      }
      if (targetPreset !== null && !(await presetOptions(ctx)).some(preset => preset.id === targetPreset)) {
        writeJson(res, 400, { error: `unknown agent preset "${targetPreset}"` })
        return
      }
      try {
        await writeStored(text, targetPreset)
        pure.set(true, text, targetPreset)
      } catch (error: unknown) {
        writeJson(res, 500, { error: messageOf(error) })
        return
      }
      writeJson(res, 200, await snapshot())
      return
    }
    if (action === 'clear') {
      try {
        await clearStored()
        pure.set(false)
      } catch (error: unknown) {
        writeJson(res, 500, { error: messageOf(error) })
        return
      }
      writeJson(res, 200, await snapshot())
      return
    }
    writeJson(res, 400, { error: 'action must be "save" or "clear"' })
  }

  ctx.effect(
    () => ctx.webServer.register({
      kind: 'exact',
      path: ROUTE,
      handler: (req: IncomingMessage, res: ServerResponse) => exclusive(() => handler(req, res)),
    }),
    'dsh-efm-integration: system prompt management route',
  )
}

interface PresetOption extends PresetRow {
  readonly isDefault: boolean
}

/** Read the usable agent-preset roster for the sidebar selector. */
async function presetOptions(ctx: Context): Promise<PresetOption[]> {
  const registry = presetRegistryOf(ctx)
  if (registry === undefined) return []
  const rows = await registry.list()
  const defaultId = registry.defaultId
  return rows
    .filter(row => row.broken === undefined)
    .map(row => ({
      id: row.id,
      isDefault: row.id === defaultId,
      ...(row.name === undefined ? {} : { name: row.name }),
      ...(row.description === undefined ? {} : { description: row.description }),
    }))
}

/** Validate the optional replacement and load it from disk when a file is named. */
async function resolveReplacement(config: Config): Promise<string | undefined> {
  const inline = config.prompt
  const file = config.promptFile
  if (inline !== undefined && file !== undefined) {
    throw new Error('prompt: set either prompt or promptFile, not both')
  }
  if (inline !== undefined) {
    if (typeof inline !== 'string' || inline.trim().length === 0) {
      throw new Error('prompt must be a non-empty string when it replaces the system prompt')
    }
    return inline
  }
  if (file === undefined) return undefined
  if (typeof file !== 'string' || file.trim().length === 0) {
    throw new Error('promptFile must be a non-empty file path')
  }
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error: unknown) {
    throw new Error(`prompt: could not read promptFile "${file}": ${messageOf(error)}`)
  }
  const content = text.replace(/^\uFEFF/, '')
  if (content.trim().length === 0) {
    throw new Error(`prompt: promptFile "${file}" is empty`)
  }
  return content
}
