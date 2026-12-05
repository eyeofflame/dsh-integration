import { readFile } from 'node:fs/promises'

import type { Context } from '@deepseek-ai/cordis'

export const name = 'dsh-efm-integration-prompt'
export const inject = ['systemPrompt']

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
 * whole system prompt when `prompt` or `promptFile` is configured.
 *
 * A replacement registers a `complete: true` section, which DSH restores as the
 * sole prompt section after assembly: every other section, including the
 * harness identity opener, is dropped. Tool schemas and runtime context (the
 * current-directory snapshot and similar user-role context) are resolved by the
 * same assembly and are not part of the replaced text. The replacement is not
 * interpolated, so `{{…}}` in it stays literal and cannot break assembly.
 * @param ctx - plugin context carrying the system-prompt registry.
 * @param config - optional complete replacement; invalid input fails at load.
 */
export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const replacement = await resolveReplacement(config)
  if (replacement === undefined) {
    ctx.systemPrompt.section({
      name: 'dsh-efm-integration:contract',
      order: 900,
      text: CONTRACT,
    })
    return
  }
  ctx.systemPrompt.section({
    name: 'dsh-efm-integration:complete',
    order: 0,
    text: replacement,
    interpolate: false,
    complete: true,
  })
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
