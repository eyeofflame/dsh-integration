import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { apply } from '../src/archive-cleaner/index.js'

const roots: string[] = []
const originalDshHome = process.env.DSH_HOME

afterEach(async () => {
  if (originalDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalDshHome
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

interface Entry {
  readonly id: string
  readonly parent?: string
  readonly origin?: 'subagent'
  readonly live?: boolean
  readonly running?: boolean
}

interface Fixture {
  readonly sessionsRoot: string
  readonly dshHome: string
  readonly paths: ReadonlyMap<string, string>
}

async function fixture(entries: readonly Entry[]): Promise<Fixture> {
  const sessionsRoot = await mkdtemp(join(tmpdir(), 'dsh-archive-endpoint-sessions-'))
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-archive-endpoint-home-'))
  roots.push(sessionsRoot, dshHome)
  process.env.DSH_HOME = dshHome
  const project = join(sessionsRoot, '--project--')
  await mkdir(project)
  const paths = new Map<string, string>()
  for (const entry of entries) {
    const directory = join(project, `session-${entry.id}`)
    await mkdir(directory)
    const file = join(directory, 'session.v4.jsonl')
    await writeFile(file, '{}\n')
    paths.set(entry.id, file)
  }
  return { sessionsRoot, dshHome, paths }
}

function header(entry: Entry): Record<string, unknown> {
  return {
    id: entry.id,
    version: 4,
    createdAt: 1,
    isSeeded: false,
    ...entry.parent === undefined ? {} : { parentSession: entry.parent },
    ...entry.origin === undefined ? {} : { origin: entry.origin },
  }
}

function context(fixtureValue: Fixture, entries: readonly Entry[]) {
  const archived = entries.filter(entry => entry.id === 'parent' || entry.id === 'busy').map(entry => entry.id)
  const detached: string[] = []
  const unarchived: string[] = []
  const stopped: string[] = []
  const listeners = new Map<string, Array<(payload: unknown) => unknown>>()
  let rejection: number | undefined
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined

  const sessions = entries.filter(entry => entry.live === true).map(entry => ({
    id: entry.id,
    header: header(entry),
  }))
  const agents = entries.filter(entry => entry.live === true).map(entry => ({
    id: entry.id,
    status: entry.running === true ? 'running' : 'idle',
    session: { header: header(entry) },
  }))
  const stored = entries.map(entry => ({
    header: header(entry),
    revision: 'revision',
    ...fixtureValue.paths.get(entry.id) === undefined
      ? {}
      : { location: { kind: 'jsonl', path: fixtureValue.paths.get(entry.id)! } },
  }))

  const ctx = {
    effect(callback: () => unknown) { return callback() },
    logger: { warn() {} },
    on(event: string, listener: (payload: unknown) => unknown) {
      const list = listeners.get(event)
      if (list === undefined) listeners.set(event, [listener])
      else list.push(listener)
      return () => {}
    },
    connection: {
      requestRejection() { return rejection },
    },
    webServer: {
      register(options: { handler: typeof handler }) {
        handler = options.handler
        return () => {}
      },
    },
    workspaceRegistry: {
      archivedSessionIds: archived,
      list: () => [{
        sessionIds: entries.map(entry => entry.id),
        detachSession: async (id: string) => { detached.push(id) },
      }],
      unarchiveSession: async (id: string) => {
        unarchived.push(id)
        const index = archived.indexOf(id)
        if (index >= 0) archived.splice(index, 1)
      },
    },
    sessionPersistence: {
      list: async () => stored,
    },
    sessions: {
      list: () => sessions,
      get: (id: string) => sessions.find(session => session.id === id),
    },
    agents: {
      list: () => agents,
      get: (id: string) => agents.find(agent => agent.id === id),
    },
    waterfall: async (event: string, payload: { sessionId: string }) => {
      if (event !== 'workspace/session-activity') return []
      return []
    },
    parallel: async (event: string, payload: { sessionId: string }) => {
      if (event === 'workspace/session-stop') stopped.push(payload.sessionId)
    },
  }

  return {
    ctx,
    detached,
    unarchived,
    stopped,
    listeners,
    setRejection(value: number | undefined) { rejection = value },
    handler: () => handler!,
  }
}

function response() {
  let status = 0
  let body = ''
  return {
    setHeader() {},
    writeHead(nextStatus: number) { status = nextStatus },
    end(chunk: string) { body = chunk },
    result() {
      let parsed: unknown = body
      try {
        parsed = JSON.parse(body) as unknown
      } catch {}
      return { status, body: parsed }
    },
  }
}

function postHeaders(confirm: string): Record<string, string> {
  return {
    host: 'localhost:8080',
    origin: 'http://localhost:8080',
    'x-dsh-efm-integration-confirm': confirm,
  }
}

describe('archived Session endpoint', () => {
  it('requires authentication, explicit confirmation, and same-origin POST requests', async () => {
    const entries: Entry[] = [{ id: 'parent' }]
    const fixtureValue = await fixture(entries)
    const test = context(fixtureValue, entries)
    await apply(test.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })

    test.setRejection(401)
    const unauthenticated = response()
    await test.handler()({ method: 'GET', headers: {} }, unauthenticated)
    expect(unauthenticated.result()).toEqual({ status: 401, body: 'unauthorized' })

    test.setRejection(undefined)
    const missingHeader = response()
    await test.handler()({ method: 'POST', headers: { host: 'localhost:8080', origin: 'http://localhost:8080' } }, missingHeader)
    expect(missingHeader.result()).toEqual({
      status: 400,
      body: { error: 'explicit delete confirmation required' },
    })

    const crossOrigin = response()
    await test.handler()({
      method: 'POST',
      headers: {
        host: 'localhost:8080',
        origin: 'https://attacker.invalid',
        'x-dsh-efm-integration-confirm': 'DELETE_ALL_ARCHIVED',
      },
    }, crossOrigin)
    expect(crossOrigin.result()).toEqual({
      status: 403,
      body: { error: 'cross-origin request refused' },
    })
    await expect(readFile(fixtureValue.paths.get('parent')!)).resolves.toEqual(Buffer.from('{}\n'))
  })

  it('refuses force deletion when the pending manifest is corrupt', async () => {
    const entries: Entry[] = [{ id: 'parent' }]
    const fixtureValue = await fixture(entries)
    const pendingFile = join(fixtureValue.dshHome, 'plugins', 'dsh-efm-integration', 'pending-deletions.json')
    await mkdir(dirname(pendingFile), { recursive: true })
    await writeFile(pendingFile, '{not json')
    const test = context(fixtureValue, entries)
    await apply(test.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })

    const force = response()
    await test.handler()({
      method: 'POST',
      headers: postHeaders('FORCE_DELETE_ARCHIVED'),
    }, force)
    expect(force.result()).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining('pending deletion manifest is unusable') },
    })
    await expect(readFile(fixtureValue.paths.get('parent')!)).resolves.toEqual(Buffer.from('{}\n'))
  })

  it('deletes an archived root with its subagent descendants but leaves forks', async () => {
    const entries: Entry[] = [
      { id: 'parent' },
      { id: 'child', parent: 'parent', origin: 'subagent' },
      { id: 'fork', parent: 'parent' },
    ]
    const fixtureValue = await fixture(entries)
    const test = context(fixtureValue, entries)
    await apply(test.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })

    const inspect = response()
    await test.handler()({ method: 'GET', headers: {} }, inspect)
    expect(inspect.result()).toMatchObject({
      status: 200,
      body: {
        count: 2,
        archivedCount: 1,
        blocked: [],
      },
    })

    const clear = response()
    await test.handler()({
      method: 'POST',
      headers: postHeaders('DELETE_ALL_ARCHIVED'),
    }, clear)
    expect(clear.result()).toMatchObject({
      status: 200,
      body: {
        mode: 'safe',
        deletedSessionIds: ['parent', 'child'],
        queuedSessionIds: [],
        restartRequired: false,
      },
    })
    await expect(readFile(fixtureValue.paths.get('parent')!)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(fixtureValue.paths.get('child')!)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(fixtureValue.paths.get('fork')!)).resolves.toEqual(Buffer.from('{}\n'))
    expect(test.detached).toEqual(['parent', 'child'])
    expect(test.unarchived).toEqual(['parent', 'child'])
  })

  it('finishes a queued forced deletion on the next start', async () => {
    const entries: Entry[] = [{ id: 'parent', live: true }]
    const fixtureValue = await fixture(entries)
    const first = context(fixtureValue, entries)
    await apply(first.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })

    const force = response()
    await first.handler()({
      method: 'POST',
      headers: postHeaders('FORCE_DELETE_ARCHIVED'),
    }, force)
    expect(force.result()).toMatchObject({
      status: 200,
      body: { queuedSessionIds: ['parent'], restartRequired: true },
    })
    await expect(readFile(fixtureValue.paths.get('parent')!)).resolves.toEqual(Buffer.from('{}\n'))

    const restartedEntries: Entry[] = [{ id: 'parent' }]
    const second = context(fixtureValue, restartedEntries)
    await apply(second.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })

    await expect(readFile(fixtureValue.paths.get('parent')!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(second.unarchived).toEqual(['parent'])
    const inspect = response()
    await second.handler()({ method: 'GET', headers: {} }, inspect)
    expect(inspect.result()).toMatchObject({
      status: 200,
      body: { count: 0, archivedCount: 0, restartRequired: false },
    })
  })

  it('keeps a queued group pending while a live Agent survives a restart', async () => {
    const liveEntries: Entry[] = [{ id: 'parent', live: true, running: true }]
    const fixtureValue = await fixture(liveEntries)
    const first = context(fixtureValue, liveEntries)
    await apply(first.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })
    const force = response()
    await first.handler()({
      method: 'POST',
      headers: postHeaders('FORCE_DELETE_ARCHIVED'),
    }, force)
    expect(force.result()).toMatchObject({ status: 200, body: { restartRequired: true } })

    const stillLive = context(fixtureValue, liveEntries)
    await apply(stillLive.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })
    await expect(readFile(fixtureValue.paths.get('parent')!)).resolves.toEqual(Buffer.from('{}\n'))
    const pending = response()
    await stillLive.handler()({ method: 'GET', headers: {} }, pending)
    expect(pending.result()).toMatchObject({
      status: 200,
      body: { restartRequired: true, queuedRoots: ['parent'] },
    })

    const released = context(fixtureValue, [{ id: 'parent' }])
    await apply(released.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })
    await expect(readFile(fixtureValue.paths.get('parent')!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(released.unarchived).toEqual(['parent'])
  })

  it('force queues a live group without deleting its log and blocks manual unarchive', async () => {
    const entries: Entry[] = [{ id: 'parent', live: true, running: true }]
    const fixtureValue = await fixture(entries)
    const test = context(fixtureValue, entries)
    await apply(test.ctx as never, { sessionsRoot: fixtureValue.sessionsRoot })

    const force = response()
    await test.handler()({
      method: 'POST',
      headers: postHeaders('FORCE_DELETE_ARCHIVED'),
    }, force)
    expect(force.result()).toMatchObject({
      status: 200,
      body: {
        mode: 'force',
        deletedSessionIds: [],
        queuedSessionIds: ['parent'],
        restartRequired: true,
      },
    })
    await expect(readFile(fixtureValue.paths.get('parent')!)).resolves.toEqual(Buffer.from('{}\n'))
    expect(test.stopped).toEqual(['parent'])
    expect(test.unarchived).toEqual([])

    const queued = response()
    await test.handler()({ method: 'GET', headers: {} }, queued)
    expect(queued.result()).toMatchObject({
      status: 200,
      body: {
        restartRequired: true,
        groups: [{ rootSessionId: 'parent', status: 'queued' }],
      },
    })

    const guard = test.listeners.get('workspace/session-unarchiving')?.[0]
    expect(guard).toBeTypeOf('function')
    expect(() => guard!({ sessionId: 'parent' })).toThrow(/queued for forced deletion/)
  })
})
