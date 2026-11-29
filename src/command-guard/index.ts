import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'

export const name = 'dsh-efm-integration-command-guard'
export const inject = ['agents']

export interface Config {
  /** Minimum sleep duration, in seconds, that is refused in a foreground call. */
  maxSleepSeconds?: number
  /** Refuse commands that scan a filesystem root. */
  denyRootScans?: boolean
  /** Allow a matching command when the call sets `run_in_background: true`. */
  allowBackground?: boolean
  /** Additional JavaScript regular expressions matched against the command text. */
  extraDenyPatterns?: string[]
}

interface CommandArguments {
  command?: unknown
  run_in_background?: unknown
}

const SHELL_TOOLS = new Set(['bash', 'pwsh'])
const POSIX_SLEEP = /\bsleep\s+(\d+(?:\.\d+)?)\s*([smhd])?\b/i
const POWERSHELL_SECONDS = /\bStart-Sleep\b[^\n;&|]*?-Seconds\s+(\d+)/i
const POWERSHELL_MILLISECONDS = /\bStart-Sleep\b[^\n;&|]*?-Milliseconds\s+(\d+)/i
const POWERSHELL_BARE = /\bStart-Sleep\s+(\d+)/i
const WINDOWS_TIMEOUT = /\btimeout(?:\.exe)?\s+\/t\s+(\d+)\b/i
const POSIX_ROOT_SCAN = /(?:^|[\s;&|])(?:find|grep|rg|ag)\b[^\n;&|]*\s\/(?:\s|$)/i
const WINDOWS_ROOT_SCAN = /\b(?:Get-ChildItem|gci|dir)\b[^\n;&|]*(?:-Recurse|\/s)\b[^\n;&|]*\s[A-Za-z]:\\(?:\s|$)/i

/**
 * Refuse shell commands that block the turn on a sleep or scan a filesystem
 * root. The denial happens before execution and names the supported
 * alternative: background jobs, an explicit timeout, or a narrower path.
 * @param ctx - plugin context owning the pre-execute listener.
 * @param config - optional thresholds and extra patterns; invalid values fail at load time.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const maxSleepSeconds = positiveNumber(config.maxSleepSeconds ?? 30, 'maxSleepSeconds')
  const denyRootScans = config.denyRootScans ?? true
  const allowBackground = config.allowBackground ?? true
  const extraPatterns = (config.extraDenyPatterns ?? []).map((source, index) => {
    try {
      return new RegExp(source, 'i')
    } catch (error: unknown) {
      throw new Error(`extraDenyPatterns[${index}] is not a valid regular expression`, { cause: error })
    }
  })

  ctx.on('tools/pre-execute', async (
    exec: ToolExecution,
    next: () => Promise<PreToolDecision>,
  ): Promise<PreToolDecision> => {
    const downstream = await next()
    if (downstream.kind !== 'allow' || exec.agent === undefined || !SHELL_TOOLS.has(exec.name)) {
      return downstream
    }

    const args = commandArguments(exec.arguments)
    if (args === undefined || typeof args.command !== 'string') return downstream
    if (allowBackground && args.run_in_background === true) return downstream

    const reason = detectBlocking(args.command, maxSleepSeconds, denyRootScans, extraPatterns)
    if (reason === undefined) return downstream

    return {
      kind: 'deny',
      reason: [
        `Refusing to run a blocking shell command because ${reason}.`,
        'Use run_in_background with job_output for long-running work, set an explicit timeoutMs, or narrow the path to the repository instead of a filesystem root.',
      ].join(' '),
      info: { name: 'dsh-efm-integration-command-guard', code: 'BLOCKING_COMMAND' },
    }
  })
}

function detectBlocking(
  command: string,
  maxSleepSeconds: number,
  denyRootScans: boolean,
  extraPatterns: readonly RegExp[],
): string | undefined {
  const sleep = sleepSeconds(command)
  if (sleep !== undefined && sleep >= maxSleepSeconds) {
    return `it waits for ${sleep} seconds with sleep`
  }
  if (denyRootScans && (POSIX_ROOT_SCAN.test(command) || WINDOWS_ROOT_SCAN.test(command))) {
    return 'it scans a filesystem root'
  }
  if (extraPatterns.some(pattern => pattern.test(command))) {
    return 'it matches a configured blocking pattern'
  }
  return undefined
}

function sleepSeconds(command: string): number | undefined {
  const posix = POSIX_SLEEP.exec(command)
  if (posix !== null) {
    const value = Number(posix[1])
    const unit = posix[2]?.toLowerCase()
    const factor = unit === 'm' ? 60 : unit === 'h' ? 3_600 : unit === 'd' ? 86_400 : 1
    return value * factor
  }
  const powershellSeconds = POWERSHELL_SECONDS.exec(command)
  if (powershellSeconds !== null) return Number(powershellSeconds[1])
  const powershellMilliseconds = POWERSHELL_MILLISECONDS.exec(command)
  if (powershellMilliseconds !== null) return Number(powershellMilliseconds[1]) / 1_000
  const powershellBare = POWERSHELL_BARE.exec(command)
  if (powershellBare !== null) return Number(powershellBare[1])
  const windowsTimeout = WINDOWS_TIMEOUT.exec(command)
  if (windowsTimeout !== null) return Number(windowsTimeout[1])
  return undefined
}

function commandArguments(value: unknown): CommandArguments | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as CommandArguments
}

function positiveNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive number`)
  }
  return value
}
