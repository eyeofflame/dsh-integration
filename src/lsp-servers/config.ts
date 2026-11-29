/**
 * Pure validation and serialization for the sidebar-managed LSP server list.
 * The file is user data, so every field is re-validated before a provider is
 * mounted or persisted.
 * @module dsh-efm-integration/lsp-servers/config
 */

/** One language server entry saved by the sidebar page. */
export interface LspServerConfig {
  /** Stable display name and provider-id suffix. */
  name: string
  /** Executable spawned without a shell. */
  command: string
  /** Arguments passed to the executable. */
  args: string[]
  /** Lowercase leading-dot extension to LSP language id. */
  extensions: Record<string, string>
}

/** Current file shape. */
export interface StoredLspServers {
  version: 1
  servers: LspServerConfig[]
}

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
const EXTENSION = /^\.[a-z0-9_+-]+$/
const LANGUAGE_ID = /^[A-Za-z0-9_+.-]+$/
const MAX_SERVERS = 100
const MAX_ARGS = 100
const MAX_ARG_CHARS = 4_096
const MAX_COMMAND_CHARS = 1_024

/**
 * Validate one server submitted by the page.
 * @param value - untrusted decoded JSON.
 * @returns a normalized server entry.
 * @throws when a field is missing, malformed, or exceeds its bound.
 */
export function parseServerDraft(value: unknown): LspServerConfig {
  if (!isRecord(value)) throw new Error('server must be an object')
  const name = readString(value['name'], 'name').trim()
  if (!NAME.test(name)) {
    throw new Error('name must match ^[a-z0-9][a-z0-9-]{0,63}$')
  }
  const command = readString(value['command'], 'command').trim()
  if (command.length === 0 || command.length > MAX_COMMAND_CHARS || /[\0\r\n]/.test(command)) {
    throw new Error('command must be a non-empty single-line executable path or name')
  }
  const args = readArgs(value['args'])
  const extensions = readExtensions(value['extensions'])
  return { name, command, args, extensions }
}

/**
 * Parse one persisted file. Invalid entries are skipped and reported without
 * preventing valid entries from loading.
 * @param value - untrusted decoded JSON.
 * @returns valid servers and one diagnostic for invalid entries.
 */
export function parseStoredServers(value: unknown): { servers: LspServerConfig[]; error?: string } {
  if (!isRecord(value) || value['version'] !== 1 || !Array.isArray(value['servers'])) {
    return { servers: [], error: 'LSP server file must contain { version: 1, servers: [...] }' }
  }
  const servers: LspServerConfig[] = []
  const errors: string[] = []
  for (const [index, entry] of value['servers'].entries()) {
    try {
      const server = parseServerDraft(entry)
      if (servers.some(existing => existing.name === server.name)) {
        throw new Error(`duplicate server name "${server.name}"`)
      }
      const conflict = findExtensionConflict(servers, server)
      if (conflict !== undefined) throw new Error(conflict)
      servers.push(server)
    } catch (error: unknown) {
      errors.push(`entry ${index + 1}: ${messageOf(error)}`)
    }
    if (servers.length > MAX_SERVERS) {
      errors.push(`only the first ${MAX_SERVERS} servers are loaded`)
      break
    }
  }
  return {
    servers,
    ...errors.length === 0 ? {} : { error: errors.join('; ') },
  }
}

/**
 * Serialize the full server list for durable storage.
 * @param servers - validated entries.
 * @returns pretty JSON with one trailing newline.
 */
export function serializeServers(servers: readonly LspServerConfig[]): string {
  const document: StoredLspServers = { version: 1, servers: [...servers] }
  return `${JSON.stringify(document, null, 2)}\n`
}

/**
 * Find an extension already claimed by another server.
 * @param servers - current entries.
 * @param candidate - entry being added.
 * @returns an actionable conflict message, or undefined.
 */
export function findExtensionConflict(
  servers: readonly LspServerConfig[],
  candidate: LspServerConfig,
): string | undefined {
  for (const server of servers) {
    if (server.name === candidate.name) continue
    for (const extension of Object.keys(candidate.extensions)) {
      const normalized = extension.toLowerCase()
      if (server.extensions[normalized] !== undefined) {
        return `extension ${normalized} is already claimed by "${server.name}"`
      }
    }
  }
  return undefined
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
