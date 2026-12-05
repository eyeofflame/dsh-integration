/**
 * Sidebar-managed language servers for the DSH `ctx.lsp` seam.
 *
 * The plugin owns the whole LSP stack: it mounts the `dsh-lsp` service, one
 * `dsh-lsp-stdio` fiber per enabled server, and the model-facing `dsh-tool-lsp`
 * tool either on demand (only while at least one provider is live) or always.
 * Enabled servers persist under the harness home, so a change made in the
 * sidebar takes effect for new queries without restarting DSH; the pooled
 * language-server processes themselves are only reclaimed when DSH exits, which
 * is why the page surfaces a restart hint instead of trying to recycle them.
 *
 * Security: preset entries cannot carry a command, and custom entries are
 * refused unless `allowCustomServers` is turned on in the plugin config. The
 * route is owner-only, same-origin, and requires a confirmation header.
 * @module dsh-efm-integration/lsp-servers
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { delimiter } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import LspService from '@deepseek-ai/dsh-lsp'
import type {} from '@deepseek-ai/dsh-lsp'
import * as LspStdio from '@deepseek-ai/dsh-lsp-stdio'
import * as ToolLsp from '@deepseek-ai/dsh-tool-lsp'

import {
  extensionsOf,
  findExtensionConflict,
  isServerName,
  parseEntryDraft,
  parseStoredServers,
  planMount,
  providerIdFor,
  serializeServers,
  type LspServerEntry,
} from './config.js'
import {
  LSP_PRESETS,
  findPreset,
  resolvePresetLaunch,
  type PresetLaunch,
  type PresetProbe,
} from './presets.js'

export const name = 'dsh-efm-integration-lsp-servers'
export const inject = ['webServer', 'connection']

/** How the `lsp` tool is kept in the model's tool list. */
export type ToolMountMode = 'lazy' | 'always'

export interface Config {
  /** Allow the page to add servers with an explicit command and arguments. */
  allowCustomServers?: boolean
  /** Presets to start enabled when the store has no entry for them yet. */
  presets?: string[]
  /** `lazy` mounts the tool only while a provider is live; `always` keeps it mounted. */
  toolMount?: ToolMountMode
  /** Bounds handed to `dsh-tool-lsp`. */
  tool?: { maxLocations?: number; maxResultChars?: number; timeoutMs?: number }
  /**
   * Pin the launch line for one preset instead of probing PATH, e.g.
   * `{ typescript: { command: 'node', args: ['C:/srv/bin/typescript-language-server', '--stdio'] } }`.
   */
  launchOverrides?: Record<string, { command: string; args?: readonly string[] }>
}

const ROUTE = '/plugins/dsh-efm-integration/lsp-servers'
const CONFIRM_HEADER = 'x-dsh-efm-integration-confirm'
const CONFIRM_VALUE = 'LSP_SERVER_CHANGE'
const MAX_BODY_BYTES = 64 * 1024
const RESTART_HINT = '语言服务器进程由 DSH 在退出时统一回收；本页面不会强杀进程。若需立即释放内存或重建索引，请自行重启 DSH。'

type MountedFiber = Awaited<ReturnType<Context['plugin']>>

interface MountRecord {
  fiber: MountedFiber
  source: string
  extensions: Record<string, string>
}

/** Holder for the optional `dsh-tool-lsp` fiber so `syncTool` can update it. */
interface ToolState {
  fiber?: MountedFiber
}

/**
 * Mount the saved servers, expose the owner-only management route, and keep the
 * provider set in sync with the page. A bad saved entry is reported in the list
 * and does not prevent the remaining entries from mounting.
 * @param ctx - plugin context carrying the web server and connection seam.
 * @param config - optional preset, tool, and custom-command overrides.
 */
export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  const allowCustomServers = config.allowCustomServers === true
  const toolMount: ToolMountMode = config.toolMount === 'always' ? 'always' : 'lazy'
  const parseOptions = { allowCustomServers }
  const file = dshHomePath('plugins', 'dsh-efm-integration', 'lsp-servers.json')
  const probe = createProbe()

  const loaded = await loadServers(file, parseOptions)
  if (loaded.error !== undefined) ctx.logger.warn(`lsp-servers: ${loaded.error}`)
  const servers = loaded.servers
  seedPresets(servers, config.presets ?? [])

  const mounted = new Map<string, MountRecord>()
  const errors = new Map<string, string>()
  const toolState: ToolState = {}

  await ctx.plugin(LspService)
  for (const entry of servers) {
    if (!entry.enabled) continue
    await attemptMount(ctx, entry, probe, mounted, errors, config.launchOverrides)
  }
  await syncTool(ctx, toolMount, config.tool, mounted, toolState)

  let queue: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task)
    queue = run.catch(() => {})
    return run
  }

  const view = (entry: LspServerEntry) => {
    const record = mounted.get(entry.name)
    const status = !entry.enabled ? 'disabled' : record !== undefined ? 'active' : 'error'
    return {
      name: entry.name,
      ...entry.preset === undefined ? {} : { preset: entry.preset },
      ...entry.command === undefined ? {} : { command: entry.command, args: entry.args ?? [] },
      enabled: entry.enabled,
      status,
      extensions: extensionsOf(entry),
      ...record === undefined ? {} : { source: record.source },
      ...errors.has(entry.name) ? { error: errors.get(entry.name) } : {},
    }
  }

  const snapshot = () => ({
    allowCustomServers,
    toolMount,
    toolMounted: toolState.fiber !== undefined,
    restartHint: RESTART_HINT,
    presets: LSP_PRESETS.map(preset => {
      const entry = servers.find(server => server.preset === preset.id)
      const override = config.launchOverrides?.[preset.id]
      const launch = override === undefined
        ? resolvePresetLaunch(preset, probe)
        : { command: override.command, args: override.args ?? [], source: 'plugin config override' }
      return {
        id: preset.id,
        label: preset.label,
        extensions: preset.extensions,
        installed: launch !== undefined,
        ...launch === undefined ? {} : { source: launch.source, command: launch.command },
        installHint: preset.installHint,
        enabled: entry?.enabled === true,
        ...entry === undefined ? {} : { name: entry.name },
      }
    }),
    servers: servers.map(view),
  })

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
      writeJson(res, 200, snapshot())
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
    if (req.headers[CONFIRM_HEADER] !== CONFIRM_VALUE) {
      writeJson(res, 400, { error: 'explicit LSP server change confirmation required' })
      return
    }
    const body = await readJson(req)
    if (body === undefined) {
      writeJson(res, 400, { error: `request body must be JSON of at most ${MAX_BODY_BYTES} bytes` })
      return
    }

    try {
      const action = body['action']
      if (action === 'restart') {
        writeJson(res, 200, { restarted: false, ...snapshot() })
        return
      }
      if (action === 'enable' || action === 'disable') {
        const presetId = readPresetId(body['preset'], action)
        const preset = findPreset(presetId)
        if (preset === undefined) {
          writeJson(res, 400, { error: `unknown preset "${presetId}"` })
          return
        }
        const rawName = typeof body['name'] === 'string' ? body['name'].trim() : ''
        const name = rawName.length > 0 ? rawName : preset.id
        if (!isServerName(name)) {
          writeJson(res, 400, { error: 'name must match ^[a-z0-9][a-z0-9-]{0,63}$' })
          return
        }
        const existing = servers.find(server => server.name === name)
        if (existing !== undefined && existing.preset === undefined) {
          writeJson(res, 409, { error: `"${name}" is a custom server; remove it before using that name for a preset` })
          return
        }
        if (existing !== undefined && existing.preset !== preset.id) {
          writeJson(res, 409, { error: `"${name}" already tracks preset "${existing.preset}"` })
          return
        }
        const entry: LspServerEntry = { name, preset: preset.id, enabled: action === 'enable' }

        const conflict = findExtensionConflict(servers, entry)
        if (conflict !== undefined) {
          writeJson(res, 409, { error: conflict })
          return
        }

        const index = servers.findIndex(server => server.name === name)
        const previous = index < 0 ? undefined : servers[index]
        if (index < 0) servers.push(entry)
        else servers[index] = entry
        try {
          await saveServers(file, servers)
        } catch (error: unknown) {
          if (index < 0) servers.splice(servers.indexOf(entry), 1)
          else if (previous !== undefined) servers[index] = previous
          writeJson(res, 500, { error: messageOf(error) })
          return
        }

        if (action === 'enable') {
          await attemptMount(ctx, entry, probe, mounted, errors, config.launchOverrides)
        } else {
          await detach(mounted, errors, name)
        }
        await syncTool(ctx, toolMount, config.tool, mounted, toolState)
        writeJson(res, 200, snapshot())
        return
      }

      if (action === 'add' || action === 'remove') {
        if (action === 'remove') {
          const target = body['name']
          if (typeof target !== 'string') {
            writeJson(res, 400, { error: 'name must be a string' })
            return
          }
          const index = servers.findIndex(server => server.name === target)
          if (index < 0) {
            writeJson(res, 404, { error: `no server named "${target}"` })
            return
          }
          const next = servers.filter((_, entryIndex) => entryIndex !== index)
          await saveServers(file, next)
          servers.splice(index, 1)
          await detach(mounted, errors, target)
          await syncTool(ctx, toolMount, config.tool, mounted, toolState)
          writeJson(res, 200, snapshot())
          return
        }

        if (!allowCustomServers) {
          writeJson(res, 403, { error: 'custom language servers are disabled; set allowCustomServers in the plugin config first' })
          return
        }
        let entry: LspServerEntry
        try {
          entry = { ...parseEntryDraft(body['server'], parseOptions), enabled: true }
        } catch (error: unknown) {
          writeJson(res, 400, { error: messageOf(error) })
          return
        }
        if (servers.some(server => server.name === entry.name)) {
          writeJson(res, 409, { error: `a server named "${entry.name}" already exists` })
          return
        }
        const conflict = findExtensionConflict(servers, entry)
        if (conflict !== undefined) {
          writeJson(res, 409, { error: conflict })
          return
        }
        const mountedNow = await attemptMount(ctx, entry, probe, mounted, errors, config.launchOverrides)
        if (!mountedNow) {
          writeJson(res, 400, { error: errors.get(entry.name) ?? 'could not start the language server' })
          return
        }
        servers.push(entry)
        try {
          await saveServers(file, servers)
        } catch (error: unknown) {
          servers.splice(servers.indexOf(entry), 1)
          await detach(mounted, errors, entry.name)
          writeJson(res, 500, { error: messageOf(error) })
          return
        }
        await syncTool(ctx, toolMount, config.tool, mounted, toolState)
        writeJson(res, 200, snapshot())
        return
      }

      writeJson(res, 400, { error: 'action must be "enable", "disable", "add", "remove", or "restart"' })
    } catch (error: unknown) {
      writeJson(res, 400, { error: messageOf(error) })
    }
  }

  ctx.effect(
    () => ctx.webServer.register({
      kind: 'exact',
      path: ROUTE,
      handler: (req, res) => exclusive(() => handler(req, res)),
    }),
    'dsh-efm-integration: LSP server management route',
  )
}

function readPresetId(value: unknown, action: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${action} requires a "preset" name`)
  }
  return value.trim()
}

async function attemptMount(
  ctx: Context,
  entry: LspServerEntry,
  probe: PresetProbe,
  mounted: Map<string, MountRecord>,
  errors: Map<string, string>,
  overrides?: Config['launchOverrides'],
): Promise<boolean> {
  const preset = entry.preset === undefined ? undefined : findPreset(entry.preset)
  const override = entry.preset === undefined ? undefined : overrides?.[entry.preset]
  const launch: PresetLaunch | undefined = override === undefined
    ? preset === undefined ? undefined : resolvePresetLaunch(preset, probe)
    : { command: override.command, args: override.args ?? [], source: 'plugin config override' }
  const plan = planMount(entry, preset, launch)
  if (plan.mount === undefined) {
    errors.set(entry.name, plan.error ?? 'could not plan this server')
    await detach(mounted, errors, entry.name, false)
    return false
  }
  try {
    const fiber = await ctx.plugin(LspStdio, {
      servers: {
        [plan.mount.providerId]: {
          command: plan.mount.launch.command,
          args: [...plan.mount.launch.args],
          extensionToLanguage: plan.mount.extensions,
        },
      },
    })
    mounted.set(entry.name, {
      fiber,
      source: plan.mount.source,
      extensions: plan.mount.extensions,
    })
    errors.delete(entry.name)
    return true
  } catch (error: unknown) {
    errors.set(entry.name, messageOf(error))
    ctx.logger.warn(`lsp-servers: could not mount "${entry.name}": ${messageOf(error)}`)
    return false
  }
}

async function detach(
  mounted: Map<string, MountRecord>,
  errors: Map<string, string>,
  name: string,
  clearError = true,
): Promise<void> {
  const record = mounted.get(name)
  mounted.delete(name)
  if (clearError) errors.delete(name)
  if (record !== undefined) await record.fiber.dispose()
}

async function syncTool(
  ctx: Context,
  mode: ToolMountMode,
  tool: Config['tool'],
  mounted: ReadonlyMap<string, MountRecord>,
  state: ToolState,
): Promise<void> {
  const shouldMount = mode === 'always' || mounted.size > 0
  if (shouldMount && state.fiber === undefined) {
    state.fiber = await ctx.plugin(ToolLsp, {
      ...(tool?.maxLocations === undefined ? {} : { maxLocations: tool.maxLocations }),
      ...(tool?.maxResultChars === undefined ? {} : { maxResultChars: tool.maxResultChars }),
      ...(tool?.timeoutMs === undefined ? {} : { timeoutMs: tool.timeoutMs }),
    })
    return
  }
  if (!shouldMount && state.fiber !== undefined) {
    const fiber = state.fiber
    delete state.fiber
    await fiber.dispose()
  }
}

async function loadServers(file: string, options: { allowCustomServers: boolean }) {
  try {
    const raw = await readFile(file, 'utf8')
    return parseStoredServers(JSON.parse(raw) as unknown, options)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { servers: [] as LspServerEntry[] }
    return { servers: [] as LspServerEntry[], error: `could not read ${file}: ${messageOf(error)}` }
  }
}

async function saveServers(file: string, servers: readonly LspServerEntry[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, serializeServers(servers), { encoding: 'utf8', mode: 0o600 })
}

/** Config presets become enabled entries only when the store is silent about them. */
function seedPresets(servers: LspServerEntry[], presets: readonly string[]): void {
  for (const presetId of presets) {
    const preset = findPreset(presetId.trim())
    if (preset === undefined) continue
    if (servers.some(server => server.name === preset.id || server.preset === preset.id)) continue
    servers.push({ name: preset.id, preset: preset.id, enabled: true })
  }
}

function createProbe(): PresetProbe {
  const pathEntries = (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(entry => entry.length > 0)
  const isFile = (path: string) => {
    try {
      return statSync(path).isFile()
    } catch {
      return false
    }
  }
  return {
    platform: process.platform,
    pathEntries,
    nodePath: process.execPath,
    env: process.env,
    isFile,
    isDirectory: path => {
      try {
        return statSync(path).isDirectory()
      } catch {
        return false
      }
    },
    listFiles: directory => {
      try {
        return readdirSync(directory)
      } catch {
        return []
      }
    },
    readJson: path => {
      try {
        return JSON.parse(readFileSync(path, 'utf8')) as unknown
      } catch {
        return undefined
      }
    },
    which: name => {
      if (name.includes('/') || name.includes('\\') || /^[A-Za-z]:/.test(name)) {
        return existsSync(name) ? name : undefined
      }
      // The harness spawns without a shell, and Node refuses `.cmd`/`.bat`
      // targets there, so only directly executable extensions count.
      const extensions = process.platform === 'win32'
        ? (process.env.PATHEXT ?? '.COM;.EXE').split(';').filter(entry => /^\.(com|exe)$/i.test(entry))
        : ['']
      for (const directory of pathEntries) {
        for (const extension of extensions) {
          const candidate = join(directory, name + extension)
          if (isFile(candidate)) return candidate
        }
      }
      return undefined
    },
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return undefined
    }
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? value as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (origin === undefined) return true
  const host = req.headers.host
  if (host === undefined) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function writeText(res: ServerResponse, status: number, body: string): void {
  if (res.writableEnded) return
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function writeJson(res: ServerResponse, status: number, value: unknown): void {
  if (res.writableEnded) return
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
