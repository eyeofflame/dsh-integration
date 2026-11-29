import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { apply } from '../src/archive-cleaner/index.js'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function sessionDirectory(id: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-endpoint-'))
  roots.push(root)
  const directory = join(root, `session-${id}`)
  await mkdir(directory)
  await writeFile(join(directory, 'session.v4.jsonl'), '{}\n')
  return join(directory, 'session.v4.jsonl')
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

describe('archived Session endpoint', () => {
  it('requires explicit confirmation and same-origin POST requests', async () => {
    const parentPath = await sessionDirectory('parent')
    const detached: string[] = []
    let rejection: number | undefined
    let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined
    let registered: { kind?: string; path?: string } | undefined
    const ctx = {
      effect(callback: () => unknown) { return callback() },
      connection: {
        requestRejection() { return rejection },
      },
      webServer: {
        register(options: { kind?: string; path?: string; handler: typeof handler }) {
          registered = options
          handler = options.handler
          return () => {}
        },
      },
      workspaceRegistry: {
        archivedSessionIds: ['parent'],
        list: () => [{ sessionIds: ['parent'], detachSession: async (id: string) => { detached.push(id) } }],
        unarchiveSession: async () => {},
      },
      sessionController: {
        list: async () => ({
          items: [{ sessionId: 'parent', running: false, agentAvailable: false }],
        }),
      },
      sessionPersistence: {
        stat: async () => ({ location: { kind: 'jsonl', path: parentPath } }),
      },
    }

    apply(ctx as never)
    expect(handler).toBeTypeOf('function')
    expect(registered?.path).toBe('/plugins/dsh-efm-integration/archived-sessions')

    rejection = 401
    const unauthenticated = response()
    await handler!({ method: 'GET', headers: {} }, unauthenticated)
    expect(unauthenticated.result()).toEqual({ status: 401, body: 'unauthorized' })

    rejection = undefined
    const missingHeader = response()
    await handler!({ method: 'POST', headers: { host: 'localhost:8080', origin: 'http://localhost:8080' } }, missingHeader)
    expect(missingHeader.result()).toEqual({
      status: 400,
      body: { error: 'explicit delete confirmation required' },
    })

    const crossOrigin = response()
    await handler!({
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
    expect(detached).toEqual([])
    await expect(readFile(parentPath)).resolves.toEqual(Buffer.from('{}\n'))
  })

  it('reports and permanently deletes archived roots with their descendants', async () => {
    const parentPath = await sessionDirectory('parent')
    const childPath = await sessionDirectory('child')
    const unrelatedPath = await sessionDirectory('unrelated')
    const detached: string[] = []
    const unarchived: string[] = []
    let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined
    const ctx = {
      effect(callback: () => unknown) { return callback() },
      connection: {
        requestRejection() { return undefined },
      },
      webServer: {
        register(options: { handler: typeof handler }) {
          handler = options.handler
          return () => {}
        },
      },
      workspaceRegistry: {
        archivedSessionIds: ['parent'],
        list: () => [{
          sessionIds: ['parent', 'child'],
          detachSession: async (id: string) => { detached.push(id) },
        }],
        unarchiveSession: async (id: string) => { unarchived.push(id) },
      },
      sessionController: {
        list: async () => ({
          items: [
            { sessionId: 'parent', running: false, agentAvailable: false },
            { sessionId: 'child', parentSessionId: 'parent', running: false, agentAvailable: false },
            { sessionId: 'unrelated', running: false, agentAvailable: false },
          ],
        }),
      },
      sessionPersistence: {
        stat: async (id: string) => {
          const path = new Map([
            ['parent', parentPath],
            ['child', childPath],
            ['unrelated', unrelatedPath],
          ]).get(id)
          return path === undefined ? undefined : { location: { kind: 'jsonl', path } }
        },
      },
    }

    apply(ctx as never)
    const inspect = response()
    await handler!({ method: 'GET', headers: {} }, inspect)
    expect(inspect.result()).toEqual({
      status: 200,
      body: { count: 2, archivedCount: 1, blocked: [] },
    })

    const clear = response()
    await handler!({
      method: 'POST',
      headers: {
        host: 'localhost:8080',
        origin: 'http://localhost:8080',
        'x-dsh-efm-integration-confirm': 'DELETE_ALL_ARCHIVED',
      },
    }, clear)
    expect(clear.result()).toEqual({
      status: 200,
      body: { deletedSessionIds: ['parent', 'child'], blocked: [], failures: [] },
    })
    await expect(readFile(parentPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(childPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(unrelatedPath)).resolves.toEqual(Buffer.from('{}\n'))
    expect(detached).toEqual(['parent', 'child'])
    expect(unarchived).toEqual(['parent'])
  })
})
