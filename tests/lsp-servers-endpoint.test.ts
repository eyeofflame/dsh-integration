import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'

import * as LspServers from '../src/lsp-servers/index.js'

interface PluginRecord {
  name: string
  config?: unknown
  disposed: boolean
}

interface Harness {
  home: string
  plugins: PluginRecord[]
  route: { kind?: string; path?: string }
  send(req: unknown, res: ResponseStub): Promise<void>
  setAdmission(admission: unknown): void
}

interface ResponseStub {
  status: number
  body: string
  headers: Record<string, string>
  writableEnded: boolean
  setHeader(name: string, value: string): void
  writeHead(status: number, headers?: Record<string, string>): void
  end(chunk?: string): void
  json(): unknown
}

const homes: string[] = []
const OWNER = { peer: { principal: { kind: 'owner' } } }
const GUEST = { peer: { principal: { kind: 'api-token' } } }

function response(): ResponseStub {
  return {
    status: 0,
    body: '',
    headers: {},
    writableEnded: false,
    setHeader(name, value) { this.headers[name] = value },
    writeHead(status, headers) {
      this.status = status
      Object.assign(this.headers, headers ?? {})
    },
    end(chunk) {
      this.body = chunk ?? ''
      this.writableEnded = true
    },
    json() {
      try {
        return JSON.parse(this.body) as unknown
      } catch {
        return this.body
      }
    },
  }
}

function request(method: string, body?: unknown, headers: Record<string, string> = {}) {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
  return {
    method,
    headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', ...headers },
    resume() {},
    [Symbol.asyncIterator]: async function * () {
      if (payload !== undefined) yield payload
    },
  }
}

async function setup(config: LspServers.Config = {}, admission: unknown = OWNER, existingHome?: string): Promise<Harness> {
  const home = existingHome ?? await mkdtemp(join(tmpdir(), 'dsh-lsp-home-'))
  if (existingHome === undefined) homes.push(home)
  process.env.DSH_HOME = home

  const plugins: PluginRecord[] = []
  let route: { kind?: string; path?: string } = {}
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined
  let current = admission

  const ctx = {
    logger: { warn: () => {} },
    effect: (task: () => unknown) => task(),
    plugin: (plugin: { name?: string }, next?: unknown) => {
      const record: PluginRecord = {
        name: String(plugin?.name ?? 'anonymous'),
        config: next,
        disposed: false,
      }
      Object.defineProperty(record, 'dispose', { value: async () => { record.disposed = true } })
      plugins.push(record)
      return Promise.resolve(record)
    },
    connection: { admit: () => current },
    webServer: {
      register(options: { kind?: string; path?: string; handler: typeof handler }) {
        route = options
        handler = options.handler
        return () => {}
      },
    },
  }

  await LspServers.apply(ctx as unknown as Context, config)

  return {
    home,
    plugins,
    route,
    send: async (req, res) => {
      if (handler === undefined) throw new Error('no route handler was registered')
      await handler(req, res)
      // The route serializes work, so let the queued task settle before reading.
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
    },
    setAdmission: (admission) => { current = admission },
  }
}

afterEach(async () => {
  delete process.env.DSH_HOME
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

async function snapshot(harness: Harness): Promise<Record<string, unknown>> {
  const res = response()
  await harness.send(request('GET'), res)
  expect(res.status).toBe(200)
  return res.json() as Record<string, unknown>
}

async function mutate(harness: Harness, body: unknown, headers: Record<string, string> = {
  'x-dsh-efm-integration-confirm': 'LSP_SERVER_CHANGE',
}) {
  const res = response()
  await harness.send(request('POST', body, headers), res)
  return res
}

const OVERRIDE: LspServers.Config = {
  launchOverrides: { typescript: { command: '/node', args: ['/srv/ts.js', '--stdio'] } },
}

describe('lsp server management route', () => {
  it('mounts the seam eagerly and registers an exact route', async () => {
    const harness = await setup()
    expect(harness.plugins.map(plugin => plugin.name)).toEqual(['Lsp'])
    expect(harness.route.kind).toBe('exact')
    expect(harness.route.path).toBe('/plugins/dsh-efm-integration/lsp-servers')
  })

  it('refuses unauthenticated and non-owner callers', async () => {
    const harness = await setup()
    harness.setAdmission({ rejection: 401 })
    const unauthorized = response()
    await harness.send(request('GET'), unauthorized)
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.body).toBe('unauthorized')

    harness.setAdmission(GUEST)
    const guest = response()
    await harness.send(request('POST', { action: 'restart' }), guest)
    expect(guest.status).toBe(403)
    expect(guest.body).toBe('owner access required')

    harness.setAdmission(OWNER)
  })

  it('reports every preset disabled with nothing mounted at first', async () => {
    const harness = await setup()
    const body = await snapshot(harness)
    expect(body.allowCustomServers).toBe(false)
    expect(body.toolMount).toBe('lazy')
    expect(body.toolMounted).toBe(false)
    expect((body.presets as unknown[]).length).toBe(6)
    expect((body.presets as Array<{ enabled: boolean }>).every(entry => !entry.enabled)).toBe(true)
    expect(body.servers).toEqual([])
    expect(typeof body.restartHint).toBe('string')
  })

  it('requires the confirmation header and same origin', async () => {
    const harness = await setup()
    const missing = await mutate(harness, { action: 'restart' }, {})
    expect(missing.status).toBe(400)
    expect(missing.json()).toEqual({ error: 'explicit LSP server change confirmation required' })

    const crossOrigin = await mutate(harness, { action: 'restart' }, {
      'x-dsh-efm-integration-confirm': 'LSP_SERVER_CHANGE',
      origin: 'https://evil.example',
    })
    expect(crossOrigin.status).toBe(403)
    expect(crossOrigin.json()).toEqual({ error: 'cross-origin request refused' })
  })

  it('enables a preset from config override, mounts it, and keeps the tool live', async () => {
    const harness = await setup(OVERRIDE)
    const res = await mutate(harness, { action: 'enable', preset: 'typescript' })
    expect(res.status).toBe(200)

    const stdio = harness.plugins.find(plugin => plugin.name === 'lsp-stdio')
    expect(stdio?.config).toEqual({ servers: { 'dsh-efm-integration-typescript': {
      command: '/node',
      args: ['/srv/ts.js', '--stdio'],
      extensionToLanguage: expect.objectContaining({ '.ts': 'typescript', '.tsx': 'typescriptreact' }),
    } } })
    expect(harness.plugins.some(plugin => plugin.name === 'tool-lsp')).toBe(true)

    const body = res.json() as Record<string, unknown>
    expect(body.toolMounted).toBe(true)
    expect((body.servers as Array<Record<string, unknown>>)[0]).toMatchObject({
      name: 'typescript', preset: 'typescript', status: 'active', source: 'plugin config override',
    })
    expect((body.presets as Array<Record<string, unknown>>).find(entry => entry.id === 'typescript'))
      .toMatchObject({ enabled: true, installed: true })

    const stored = JSON.parse(await readFile(join(harness.home, 'plugins', 'dsh-efm-integration', 'lsp-servers.json'), 'utf8'))
    expect(stored).toEqual({ version: 2, servers: [{ name: 'typescript', preset: 'typescript', enabled: true }] })
  })

  it('disables a preset by disposing its provider and the lazy tool', async () => {
    const harness = await setup(OVERRIDE)
    await mutate(harness, { action: 'enable', preset: 'typescript' })
    const stdio = harness.plugins.find(plugin => plugin.name === 'lsp-stdio')!
    const tool = harness.plugins.find(plugin => plugin.name === 'tool-lsp')!

    const res = await mutate(harness, { action: 'disable', preset: 'typescript' })
    expect(stdio.disposed).toBe(true)
    expect(tool.disposed).toBe(true)
    expect((res.json() as Record<string, unknown>).toolMounted).toBe(false)
    expect(((res.json() as Record<string, unknown>).servers as Array<Record<string, unknown>>)[0])
      .toMatchObject({ status: 'disabled', enabled: false })

    const stored = JSON.parse(await readFile(join(harness.home, 'plugins', 'dsh-efm-integration', 'lsp-servers.json'), 'utf8'))
    expect(stored.servers[0].enabled).toBe(false)
  })

  it('keeps the tool mounted in always mode with no providers', async () => {
    const harness = await setup({ toolMount: 'always' })
    expect(harness.plugins.some(plugin => plugin.name === 'tool-lsp')).toBe(true)
    const body = await snapshot(harness)
    expect(body.toolMounted).toBe(true)
    expect(body.toolMount).toBe('always')
  })

  it('reports an error instead of mounting a preset that is not installed', async () => {
    const harness = await setup()
    const body = await snapshot(harness)
    const missing = (body.presets as Array<Record<string, unknown>>).find(preset => preset.installed === false)
    expect(missing, 'expected at least one preset to be absent on this machine').toBeDefined()

    const res = await mutate(harness, { action: 'enable', preset: String(missing?.id) })
    expect(res.status).toBe(200)
    expect(harness.plugins.some(plugin => plugin.name === 'lsp-stdio')).toBe(false)
    expect(harness.plugins.some(plugin => plugin.name === 'tool-lsp')).toBe(false)
    const entry = ((res.json() as Record<string, unknown>).servers as Array<Record<string, unknown>>)[0]
    expect(entry?.status).toBe('error')
    expect(String(entry?.error)).toContain('not installed on this machine')
    expect(String(entry?.error)).toContain(String(missing?.installHint))
  })

  it('refuses unknown presets, name clashes, and duplicate extensions', async () => {
    const harness = await setup(OVERRIDE)
    const unknown = await mutate(harness, { action: 'enable', preset: 'cobol' })
    expect(unknown.status).toBe(400)
    expect(unknown.json()).toEqual({ error: 'unknown preset "cobol"' })

    await mutate(harness, { action: 'enable', preset: 'typescript' })
    const clash = await mutate(harness, { action: 'enable', preset: 'typescript', name: 'other' })
    expect(clash.status).toBe(409)
    expect(String((clash.json() as Record<string, string>).error)).toContain('already claimed')
  })

  it('refuses custom commands until the switch is on', async () => {
    const harness = await setup()
    const res = await mutate(harness, { action: 'add', server: {
      name: 'extra', command: 'clangd', args: [], extensions: { '.ino': 'cpp' },
    } })
    expect(res.status).toBe(403)
    expect(String((res.json() as Record<string, string>).error)).toContain('custom language servers are disabled')
    expect(harness.plugins.some(plugin => plugin.name === 'lsp-stdio')).toBe(false)
  })

  it('adds, removes, and reloads a custom server from the store', async () => {
    const harness = await setup({ allowCustomServers: true })
    const added = await mutate(harness, { action: 'add', server: {
      name: 'microcontroller', command: 'clangd', args: ['--background-index'], extensions: { '.ino': 'cpp' },
    } })
    expect(added.status).toBe(200)
    const stdio = harness.plugins.find(plugin => plugin.name === 'lsp-stdio')
    expect(stdio?.config).toEqual({ servers: { 'dsh-efm-integration-microcontroller': {
      command: 'clangd', args: ['--background-index'], extensionToLanguage: { '.ino': 'cpp' },
    } } })

    const removed = await mutate(harness, { action: 'remove', name: 'microcontroller' })
    expect((removed.json() as Record<string, unknown>).servers).toEqual([])
    expect(stdio?.disposed).toBe(true)
    expect(await snapshot(harness)).toMatchObject({ toolMounted: false })
  })

  it('re-mounts persisted entries on the next load', async () => {
    const first = await setup({ allowCustomServers: true })
    await mutate(first, { action: 'add', server: {
      name: 'persisted', command: 'clangd', extensions: { '.xyz': 'cpp' },
    } })
    expect(first.plugins.some(plugin => plugin.name === 'lsp-stdio')).toBe(true)

    const again = await setup({ allowCustomServers: true }, OWNER, first.home)
    const body = await snapshot(again)
    expect((body.servers as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'persisted', status: 'active' })
    expect(again.plugins.filter(plugin => plugin.name === 'lsp-stdio').length).toBe(1)
  })

  it('rolls back an in-memory enable when the durable write fails', async () => {
    const broken = await mkdtemp(join(tmpdir(), 'dsh-lsp-broken-'))
    homes.push(broken)
    const blocker = join(broken, 'not-a-directory')
    await writeFile(blocker, 'blocker')
    process.env.DSH_HOME = blocker

    const plugins: PluginRecord[] = []
    let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined
    const ctx = {
      logger: { warn: () => {} },
      effect: (task: () => unknown) => task(),
      plugin: () => Promise.resolve({ dispose: async () => {} }),
      connection: { admit: () => OWNER },
      webServer: { register: (options: { handler: typeof handler }) => { handler = options.handler; return () => {} } },
    }
    await LspServers.apply(ctx as unknown as Context, OVERRIDE)

    const res = response()
    await handler!(request('POST', { action: 'enable', preset: 'typescript' }, {
      'x-dsh-efm-integration-confirm': 'LSP_SERVER_CHANGE',
    }), res)
    expect(res.status).toBe(500)

    const list = response()
    await handler!(request('GET'), list)
    expect((list.json() as Record<string, unknown>).servers).toEqual([])
  })

  it('answers restart requests with guidance only', async () => {
    const harness = await setup(OVERRIDE)
    await mutate(harness, { action: 'enable', preset: 'typescript' })
    const before = harness.plugins.length

    const res = await mutate(harness, { action: 'restart' })
    expect(res.status).toBe(200)
    expect(res.json()).toMatchObject({ restarted: false })
    expect(harness.plugins.length).toBe(before)
    expect(harness.plugins.every(plugin => !plugin.disposed)).toBe(true)
  })
})
