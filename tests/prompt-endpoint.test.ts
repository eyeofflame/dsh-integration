import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import * as IntegrationPrompt from '../src/prompt/index.js'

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

interface Harness {
  home: string
  route: { kind?: string; path?: string }
  send(req: unknown, res: ResponseStub): Promise<void>
  setAdmission(value: unknown): void
}

const OWNER = { peer: { principal: { kind: 'owner' } } }
const GUEST = { peer: { principal: { kind: 'api-token' } } }
const CONFIRM = { 'x-dsh-efm-integration-confirm': 'SYSTEM_PROMPT_CHANGE' }

let previousHome: string | undefined
let home: string | undefined

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  home = await mkdtemp(join(tmpdir(), 'dsh-prompt-route-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (home !== undefined) await rm(home, { recursive: true, force: true })
  home = undefined
})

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
  const payload = body === undefined ? undefined : typeof body === 'string'
    ? Buffer.from(body)
    : Buffer.from(JSON.stringify(body))
  return {
    method,
    headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080', ...headers },
    resume() {},
    [Symbol.asyncIterator]: async function * () {
      if (payload !== undefined) yield payload
    },
  }
}

async function setup(
  config: IntegrationPrompt.Config = {},
  admission: unknown = OWNER,
  registry?: unknown,
): Promise<Harness> {
  let route: { kind?: string; path?: string } = {}
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined
  let current = admission

  const ctx = {
    logger: { warn: () => {} },
    effect: (task: () => unknown) => task(),
    provide: () => () => {},
    on: () => () => {},
    get: (name: string) => name === 'agentPresets' ? registry : undefined,
    connection: { admit: () => current },
    systemPrompt: {
      section: () => {},
      suppressRuntimeContext: () => () => {},
    },
    webServer: {
      register(options: { kind?: string; path?: string; handler: typeof handler }) {
        route = options
        handler = options.handler
        return () => {}
      },
    },
  }

  await IntegrationPrompt.apply(ctx as unknown as Context, config)

  return {
    home: home!,
    route,
    send: async (req, res) => {
      if (handler === undefined) throw new Error('no route handler was registered')
      await handler(req, res)
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
    },
    setAdmission: value => { current = value },
  }
}

async function get(harness: Harness): Promise<Record<string, unknown>> {
  const res = response()
  await harness.send(request('GET'), res)
  expect(res.status).toBe(200)
  return res.json() as Record<string, unknown>
}

async function post(harness: Harness, body: unknown, headers: Record<string, string> = CONFIRM): Promise<ResponseStub> {
  const res = response()
  await harness.send(request('POST', body, headers), res)
  return res
}

function storePath(root: string): string {
  return join(root, 'plugins', 'dsh-efm-integration', 'system-prompt.json')
}

describe('system prompt management route', () => {
  it('registers an exact route and reports the default state to an owner', async () => {
    const harness = await setup()

    expect(harness.route).toMatchObject({ kind: 'exact', path: '/plugins/dsh-efm-integration/system-prompt' })
    expect(await get(harness)).toMatchObject({
      source: 'default',
      lockedByConfig: false,
      pureMode: false,
      targetPreset: null,
      presets: [],
      defaultPresetId: '',
      targetPresetAvailable: true,
      text: expect.stringContaining('Coding-agent execution contract'),
    })
  })

  it('refuses non-owners and cross-origin writes', async () => {
    const harness = await setup()
    harness.setAdmission(GUEST)

    const denied = response()
    await harness.send(request('GET'), denied)
    expect(denied.status).toBe(403)
    expect(denied.body).toContain('owner')

    harness.setAdmission(OWNER)
    expect((await post(harness, { action: 'clear' }, { ...CONFIRM, origin: 'http://evil.example' })).status).toBe(403)
  })

  it('requires the confirmation header and a bounded JSON body', async () => {
    const harness = await setup()

    expect((await post(harness, { action: 'clear' }, {})).status).toBe(400)
    expect((await post(harness, '{bad json')).status).toBe(400)
    expect((await post(harness, 'x'.repeat(64 * 1024 + 2))).status).toBe(400)
  })

  it('saves, reports, and clears a replacement prompt', async () => {
    const harness = await setup()

    const saved = await post(harness, { action: 'save', text: 'Answer only in French.' })
    expect(saved.status).toBe(200)
    expect(await get(harness)).toMatchObject({
      source: 'custom',
      pureMode: true,
      text: 'Answer only in French.',
      length: Buffer.byteLength('Answer only in French.'),
    })
    expect(JSON.parse(await readFile(storePath(harness.home), 'utf8'))).toMatchObject({
      version: 2,
      text: 'Answer only in French.',
      targetPreset: null,
    })

    const cleared = await post(harness, { action: 'clear' })
    expect(cleared.status).toBe(200)
    expect(await get(harness)).toMatchObject({ source: 'default', pureMode: false })
    await expect(stat(storePath(harness.home))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects invalid text and unknown actions without changing state', async () => {
    const harness = await setup()

    expect((await post(harness, { action: 'save', text: '   ' })).status).toBe(400)
    expect((await post(harness, { action: 'save', text: 42 })).status).toBe(400)
    expect((await post(harness, { action: 'explode' })).status).toBe(400)
    expect(await get(harness)).toMatchObject({ source: 'default', pureMode: false })
  })

  it('keeps deployment configuration authoritative', async () => {
    await mkdir(join(home!, 'plugins', 'dsh-efm-integration'), { recursive: true })
    await writeFile(storePath(home!), JSON.stringify({ version: 1, text: 'Saved', updatedAt: 'now' }), 'utf8')
    const harness = await setup({ prompt: 'From patch.' })

    expect(await get(harness)).toMatchObject({ source: 'config', lockedByConfig: true, text: 'From patch.' })
    expect((await post(harness, { action: 'save', text: 'Ignored' })).status).toBe(403)
    expect(await get(harness)).toMatchObject({ source: 'config', pureMode: false })
  })

  it('reports write failures without entering pure mode', async () => {
    const harness = await setup()
    await mkdir(storePath(harness.home), { recursive: true })

    const failed = await post(harness, { action: 'save', text: 'Will not persist.' })
    expect(failed.status).toBe(500)
    expect(await get(harness)).toMatchObject({ source: 'default', pureMode: false })
  })

  it('reads a version 1 record as targeting every preset', async () => {
    await mkdir(join(home!, 'plugins', 'dsh-efm-integration'), { recursive: true })
    await writeFile(storePath(home!), JSON.stringify({
      version: 1, text: 'Legacy prompt.', updatedAt: 'earlier',
    }), 'utf8')

    const harness = await setup()
    expect(await get(harness)).toMatchObject({
      source: 'custom', pureMode: true, text: 'Legacy prompt.', targetPreset: null,
    })
  })

  it('saves a prompt for one preset and validates the target against the roster', async () => {
    const registry = {
      defaultId: 'standard',
      list: async () => [
        { id: 'standard', name: 'Standard' },
        { id: 'minimal', name: 'Minimal', description: 'Few tools' },
        { id: 'broken', broken: 'missing service' },
      ],
      composedPreset: () => undefined,
    }
    const harness = await setup({}, OWNER, registry)

    expect(await get(harness)).toMatchObject({
      defaultPresetId: 'standard',
      presets: [
        { id: 'standard', name: 'Standard', isDefault: true },
        { id: 'minimal', name: 'Minimal', description: 'Few tools', isDefault: false },
      ],
    })

    const saved = await post(harness, {
      action: 'save', text: 'Only for minimal.', targetPreset: 'minimal',
    })
    expect(saved.status).toBe(200)
    expect(await get(harness)).toMatchObject({
      source: 'custom', pureMode: true, text: 'Only for minimal.',
      targetPreset: 'minimal', targetPresetAvailable: true,
    })
    expect(JSON.parse(await readFile(storePath(harness.home), 'utf8'))).toMatchObject({
      version: 2, targetPreset: 'minimal',
    })

    expect((await post(harness, {
      action: 'save', text: 'No such preset.', targetPreset: 'missing',
    })).status).toBe(400)
    expect((await post(harness, {
      action: 'save', text: 'Invalid target.', targetPreset: 42,
    })).status).toBe(400)
    expect(await get(harness)).toMatchObject({ targetPreset: 'minimal', text: 'Only for minimal.' })

    expect((await post(harness, {
      action: 'save', text: 'Everywhere.', targetPreset: 'all',
    })).status).toBe(200)
    expect(await get(harness)).toMatchObject({ targetPreset: null, text: 'Everywhere.' })
  })

  it('reports a stale target preset without applying it globally', async () => {
    await mkdir(join(home!, 'plugins', 'dsh-efm-integration'), { recursive: true })
    await writeFile(storePath(home!), JSON.stringify({
      version: 2, text: 'Retired preset.', targetPreset: 'retired', updatedAt: 'earlier',
    }), 'utf8')

    const harness = await setup({}, OWNER, {
      defaultId: 'standard',
      list: async () => [{ id: 'standard' }],
      composedPreset: () => undefined,
    })
    expect(await get(harness)).toMatchObject({
      source: 'custom', pureMode: true, targetPreset: 'retired', targetPresetAvailable: false,
    })
  })
})
