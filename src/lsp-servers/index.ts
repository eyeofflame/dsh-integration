/**
 * Sidebar-managed local LSP servers. The route reads and writes one JSON file
 * under the harness home; each saved server mounts one `dsh-lsp-stdio` child
 * with a unique provider id, so removing a server disposes only its provider.
 * @module dsh-efm-integration/lsp-servers
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-lsp'
import * as LspStdio from '@deepseek-ai/dsh-lsp-stdio'

import {
  findExtensionConflict,
  parseServerDraft,
  parseStoredServers,
  serializeServers,
  type LspServerConfig,
} from './config.js'

export const name = 'dsh-efm-integration-lsp-servers'
export const inject = ['webServer', 'lsp']

const ROUTE = '/plugins/dsh-efm-integration/lsp-servers'
const CONFIRM_HEADER = 'x-dsh-efm-integration-confirm'
const CONFIRM_VALUE = 'LSP_SERVER_CHANGE'
const MAX_BODY_BYTES = 64 * 1024

type MountedFiber = Awaited<ReturnType<Context['plugin']>>

interface MountedServer {
  readonly fiber: MountedFiber
  readonly server: LspServerConfig
}

/**
 * Load saved servers, mount one child provider per entry, and expose the
 * owner-only management route. A bad saved entry is reported in the list and
 * does not prevent the remaining entries from mounting.
 * @param ctx - plugin context carrying the web server and LSP seam.
 */
export async function apply(ctx: Context): Promise<void> {
  const file = dshHomePath('plugins', 'dsh-efm-integration', 'lsp-servers.json')
  const loaded = await loadServers(file)
  if (loaded.error !== undefined) ctx.logger.warn(`lsp-servers: ${loaded.error}`)

  const servers = loaded.servers
  const mounted = new Map<string, MountedServer>()
  const errors = new Map<string, string>()

  for (const server of servers) {
    try {
      mounted.set(server.name, { fiber: await mount(ctx, server), server })
    } catch (error: unknown) {
      errors.set(server.name, messageOf(error))
      ctx.logger.warn(`lsp-servers: could not mount "${server.name}": ${messageOf(error)}`)
    }
  }

  let queue: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task)
    queue = run.catch(() => {})
    return run
  }

  const list = (): unknown[] => servers.map(server => ({
    ...server,
    status: mounted.has(server.name) ? 'active' : 'error',
    ...errors.has(server.name) ? { error: errors.get(server.name) } : {},
  }))

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (req.method === 'GET') {
        sendJson(res, 200, { servers: list() })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      if (!sameOrigin(req)) {
        sendJson(res, 403, { error: 'cross-origin request refused' })
        return
      }
      if (req.headers[CONFIRM_HEADER] !== CONFIRM_VALUE) {
        sendJson(res, 400, { error: 'explicit LSP server change confirmation required' })
        return
      }
      const body = await readJson(req)
      if (body === undefined) {
        sendJson(res, 400, { error: `request body must be JSON of at most ${MAX_BODY_BYTES} bytes` })
        return
      }

      const action = body['action']
      if (action === 'add') {
        const draft = parseServerDraft(body['server'])
        if (servers.some(server => server.name === draft.name)) {
          sendJson(res, 409, { error: `a server named "${draft.name}" already exists` })
          return
        }
        const conflict = findExtensionConflict(servers, draft)
        if (conflict !== undefined) {
          sendJson(res, 409, { error: conflict })
          return
        }
        const fiber = await mount(ctx, draft)
        servers.push(draft)
        mounted.set(draft.name, { fiber, server: draft })
        errors.delete(draft.name)
        try {
          await saveServers(file, servers)
        } catch (error: unknown) {
          servers.splice(servers.indexOf(draft), 1)
          mounted.delete(draft.name)
          await fiber.dispose()
          throw error
        }
        sendJson(res, 200, { servers: list() })
        return
      }

      if (action === 'remove') {
        const target = body['name']
        if (typeof target !== 'string') {
          sendJson(res, 400, { error: 'name must be a string' })
          return
        }
        const index = servers.findIndex(server => server.name === target)
        if (index < 0) {
          sendJson(res, 404, { error: `no server named "${target}"` })
          return
        }
        const next = servers.filter((_, entryIndex) => entryIndex !== index)
        await saveServers(file, next)
        servers.splice(index, 1)
        const active = mounted.get(target)
        mounted.delete(target)
        errors.delete(target)
        if (active !== undefined) await active.fiber.dispose()
        sendJson(res, 200, { servers: list() })
        return
      }

      sendJson(res, 400, { error: 'action must be "add" or "remove"' })
    } catch (error: unknown) {
      sendJson(res, 400, { error: messageOf(error) })
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (peer?.principal.kind !== 'owner') {
        sendJson(res, 403, { error: 'owner access required' })
        return
      }
      await exclusive(() => handler(req, res))
    },
  }), 'dsh-efm-integration: LSP server management route')
}

async function mount(ctx: Context, server: LspServerConfig): Promise<MountedFiber> {
  const providerId = `dsh-efm-integration-${server.name}`
  const fiber = ctx.plugin(LspStdio, {
    servers: {
      [providerId]: {
        command: server.command,
        args: server.args,
        extensionToLanguage: server.extensions,
      },
    },
  })
  await fiber
  return fiber
}

async function loadServers(file: string): Promise<{ servers: LspServerConfig[]; error?: string }> {
  try {
    const raw = await readFile(file, 'utf8')
    return parseStoredServers(JSON.parse(raw) as unknown)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { servers: [] }
    return { servers: [], error: `could not read ${file}: ${messageOf(error)}` }
  }
}

async function saveServers(file: string, servers: readonly LspServerConfig[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, serializeServers(servers), { encoding: 'utf8', mode: 0o600 })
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

function sendJson(res: ServerResponse, status: number, value: unknown): void {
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
