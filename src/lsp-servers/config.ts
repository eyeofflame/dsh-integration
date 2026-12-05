/**
 * Pure validation, resolution, and serialization for the sidebar-managed LSP
 * server list. The store is user data, so every field is re-validated before a
 * provider is mounted or persisted.
 *
 * Version 2 entries are either preset-managed (the page can only enable or
 * disable a built-in language server) or custom (an explicit command and
 * arguments, refused unless `allowCustomServers` is on).
 * @module dsh-efm-integration/lsp-servers/config
 */

import { findPreset, type LspPreset, type PresetLaunch } from './presets.js'

/** One persisted language-server entry. */
export interface LspServerEntry {
  /** Stable display name and provider-id suffix. */
  name: string
  /** Preset id for built-in servers; absent for custom entries. */
  preset?: string
  /** Executable spawned without a shell (custom entries only). */
  command?: string
  /** Arguments passed to the executable (custom entries only). */
  args?: string[]
  /** Lowercase leading-dot extension to LSP language id (custom entries only). */
  extensions?: Record<string, string>
  /** Whether the provider is mounted. */
  enabled: boolean
}

/** Current store shape. */
export interface StoredLspServers {
  version: 2
  servers: LspServerEntry[]
}

/** Options that decide which entries are acceptable. */
export interface ParseOptions {
  /** Whether custom command entries may be read or written. */
  allowCustomServers: boolean
}

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
const EXTENSION = /^\.[a-z0-9_+-]+$/
const LANGUAGE_ID = /^[A-Za-z0-9_+.-]+$/
const MAX_SERVERS = 100
const MAX_ARGS = 100
const MAX_ARG_CHARS = 4096
const MAX_COMMAND_CHARS = 1024
const SHELL_META = /[;&|`$<>\n\r\t]/
const BANNED_COMMANDS = new Set([
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'sh', 'bash', 'zsh',
  'conhost.exe', 'wscript.exe', 'cscript.exe', 'mshta.exe', 'rundll32.exe',
])

/** Whether one string is an acceptable server name (also the provider-id suffix). */
export function isServerName(value: string): boolean {
  return NAME.test(value)
}

/**
 * Validate one entry submitted by the page.
 * @param value - untrusted decoded JSON.
 * @param options - whether custom commands are permitted.
 * @returns a normalized entry.
 * @throws when a field is missing, malformed, or exceeds its bound.
 */
export function parseEntryDraft(value: unknown, options: ParseOptions): LspServerEntry {
  if (!isRecord(value)) throw new Error('server must be an object')
  const name = readString(value['name'], 'name').trim()
  if (!NAME.test(name)) throw new Error('name must match ^[a-z0-9][a-z0-9-]{0,63}$')
  const enabled = readEnabled(value['enabled'])
  const preset = value['preset']

  if (preset !== undefined) {
    const presetId = readString(preset, 'preset').trim()
    if (findPreset(presetId) === undefined) throw new Error(`unknown preset "${presetId}"`)
    if (value['command'] !== undefined || value['args'] !== undefined) {
      throw new Error('preset entries must not carry command or args')
    }
    if (value['extensions'] !== undefined) throw new Error('preset entries take extensions from the preset')
    return { name, preset: presetId, enabled }
  }

  if (!options.allowCustomServers) {
    throw new Error('custom language servers are disabled; set allowCustomServers in the plugin config to enable them')
  }
  const command = readString(value['command'], 'command').trim()
  if (command.length === 0 || command.length > MAX_COMMAND_CHARS) {
    throw new Error(`command must be a non-empty path or name of at most ${MAX_COMMAND_CHARS} characters`)
  }
  if (/[\0\r\n]/.test(command)) throw new Error('command must be a single line')
  if (SHELL_META.test(command)) throw new Error('command must not contain shell metacharacters')
  if (BANNED_COMMANDS.has(command.toLowerCase()) || BANNED_COMMANDS.has(baseName(command).toLowerCase())) {
    throw new Error('command must not be a shell or script host')
  }
  const args = readArgs(value['args'])
  const extensions = readExtensions(value['extensions'])
  return { name, command, args, extensions, enabled }
}

/**
 * Parse one persisted document. Invalid entries are skipped and reported without
 * preventing valid entries from loading.
 * @param value - untrusted decoded JSON.
 * @param options - whether custom commands are permitted.
 * @returns valid entries and one combined diagnostic.
 */
export function parseStoredServers(value: unknown, options: ParseOptions): { servers: LspServerEntry[]; error?: string } {
  if (!isRecord(value) || value['version'] !== 2 || !Array.isArray(value['servers'])) {
    return { servers: [], error: 'LSP server file must contain { version: 2, servers: [...] }' }
  }
  const servers: LspServerEntry[] = []
  const errors: string[] = []
  for (const [index, entry] of (value['servers'] as unknown[]).entries()) {
    try {
      const server = parseEntryDraft(entry, options)
      if (servers.some(existing => existing.name === server.name)) {
        throw new Error(`duplicate server name "${server.name}"`)
      }
      const conflict = findExtensionConflict(servers, server)
      if (conflict !== undefined) throw new Error(conflict)
      servers.push(server)
    } catch (error: unknown) {
      errors.push(`entry ${index + 1}: ${messageOf(error)}`)
    }
    if (servers.length >= MAX_SERVERS) {
      errors.push(`only the first ${MAX_SERVERS} servers are loaded`)
      break
    }
  }
  return { servers, ...errors.length === 0 ? {} : { error: errors.join('; ') } }
}

/**
 * Serialize the full server list for durable storage.
 * @param servers - validated entries.
 * @returns pretty JSON with one trailing newline.
 */
export function serializeServers(servers: readonly LspServerEntry[]): string {
  const document: StoredLspServers = { version: 2, servers: servers.map(copyEntry) }
  return `${JSON.stringify(document, null, 2)}\n`
}

/**
 * Find an extension already claimed by another enabled server.
 * @param servers - current entries.
 * @param candidate - entry being added or enabled.
 * @returns an actionable conflict message, or undefined.
 */
export function findExtensionConflict(
  servers: readonly LspServerEntry[],
  candidate: LspServerEntry,
): string | undefined {
  const claimed = extensionsOf(candidate)
  if (!candidate.enabled || Object.keys(claimed).length === 0) return undefined
  for (const server of servers) {
    if (server.name === candidate.name || !server.enabled) continue
    for (const extension of Object.keys(claimed)) {
      if (extensionsOf(server)[extension] !== undefined) {
        return `extension ${extension} is already claimed by "${server.name}"`
      }
    }
  }
  return undefined
}

/**
 * Resolve the extension map an entry uses: its preset, or its own mapping.
 * @param entry - persisted entry.
 * @returns the map, empty when the entry names an unknown preset.
 */
export function extensionsOf(entry: LspServerEntry): Record<string, string> {
  if (entry.preset === undefined) return { ...(entry.extensions ?? {}) }
  return { ...(findPreset(entry.preset)?.extensions ?? {}) }
}

/** One effective mount: what `dsh-lsp-stdio` is configured with. */
export interface EffectiveMount {
  /** Entry being mounted. */
  entry: LspServerEntry
  /** Branded-safe provider id reserved on `ctx.lsp`. */
  providerId: string
  /** Launch line actually spawned. */
  launch: { command: string; args: readonly string[] }
  /** Extension map handed to the provider. */
  extensions: Record<string, string>
  /** Preset label or custom command, for the page. */
  source: string
}

/** Provider id namespaced to this bundle so other bundles cannot collide. */
export function providerIdFor(name: string): string {
  return `dsh-efm-integration-${name}`
}

/**
 * Turn one entry into the launch it should mount with.
 * @param entry - enabled entry.
 * @param preset - preset for preset entries.
 * @param launch - resolved preset launch, when the machine has one.
 * @returns the effective mount, or an actionable reason.
 */
export function planMount(
  entry: LspServerEntry,
  preset: LspPreset | undefined,
  launch: PresetLaunch | undefined,
): { mount?: EffectiveMount; error?: string } {
  if (!entry.enabled) return { error: 'disabled' }
  if (entry.preset !== undefined) {
    if (preset === undefined) return { error: `unknown preset "${entry.preset}"` }
    if (launch === undefined) return { error: `not installed on this machine; ${preset.installHint}` }
    return { mount: {
      entry,
      providerId: providerIdFor(entry.name),
      launch: { command: launch.command, args: [...launch.args] },
      extensions: { ...preset.extensions },
      source: launch.source,
    } }
  }
  if (entry.command === undefined) return { error: 'custom entry is missing its command' }
  return { mount: {
    entry,
    providerId: providerIdFor(entry.name),
    launch: { command: entry.command, args: [...(entry.args ?? [])] },
    extensions: extensionsOf(entry),
    source: entry.command,
  } }
}

function copyEntry(entry: LspServerEntry): LspServerEntry {
  const { name, enabled } = entry
  return {
    name,
    ...entry.preset === undefined ? {} : { preset: entry.preset },
    ...entry.command === undefined ? {} : { command: entry.command },
    ...entry.args === undefined ? {} : { args: [...entry.args] },
    ...entry.preset === undefined ? { extensions: { ...(entry.extensions ?? {}) } } : {},
    enabled,
  }
}

function readEnabled(value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value !== 'boolean') throw new Error('enabled must be a boolean')
  return value
}

function readArgs(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('args must be an array of strings')
  if (value.length > MAX_ARGS) throw new Error(`args must contain at most ${MAX_ARGS} entries`)
  return value.map((entry, index) => {
    const arg = readString(entry, `args[${index}]`)
    if (arg.length > MAX_ARG_CHARS || /[\0\r\n]/.test(arg)) {
      throw new Error(`args[${index}] must be a single-line string of at most ${MAX_ARG_CHARS} characters`)
    }
    return arg
  })
}

function readExtensions(value: unknown): Record<string, string> {
  if (!isRecord(value)) throw new Error('extensions must be an object mapping .ext to a language id')
  const entries = Object.entries(value)
  if (entries.length === 0) throw new Error('extensions must contain at least one entry')
  if (entries.length > 100) throw new Error('extensions must contain at most 100 entries')
  const extensions: Record<string, string> = {}
  for (const [rawExtension, rawLanguage] of entries) {
    const extension = rawExtension.trim().toLowerCase()
    if (!EXTENSION.test(extension)) throw new Error(`invalid extension "${rawExtension}"`)
    const language = readString(rawLanguage, `extensions[${rawExtension}]`).trim()
    if (!LANGUAGE_ID.test(language)) throw new Error(`invalid language id for ${extension}`)
    extensions[extension] = language
  }
  return extensions
}

function readString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts.at(-1) ?? path
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
