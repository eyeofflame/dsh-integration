import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  clearArchivedSessions,
  inspectArchivedSessions,
  type ArchiveCleanerDependencies,
  type DeletionSessionSummary,
} from '../src/archive-cleaner/core.js'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function sessionDirectory(id: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-cleaner-'))
  roots.push(root)
  const directory = join(root, `session-${id}`)
  await mkdir(directory)
  await writeFile(join(directory, 'session.v4.jsonl'), '{}\n')
  return join(directory, 'session.v4.jsonl')
}

function dependencies(
  summaries: DeletionSessionSummary[],
  paths: ReadonlyMap<string, string>,
): ArchiveCleanerDependencies & {
  detached: string[]
  unarchived: string[]
} {
  const detached: string[] = []
  const unarchived: string[] = []
  return {
    archivedSessionIds: ['parent'],
    summaries,
    statSession: async sessionId => {
      const path = paths.get(sessionId)
      return path === undefined ? undefined : { location: { kind: 'jsonl', path } }
    },
    detachSession: async sessionId => { detached.push(sessionId) },
    unarchiveSession: async sessionId => { unarchived.push(sessionId) },
    detached,
    unarchived,
  }
}

describe('archived Session cleaner', () => {
  it('plans archived roots and their descendant Sessions only', async () => {
    const parentPath = await sessionDirectory('parent')
    const childPath = await sessionDirectory('child')
    const unrelatedPath = await sessionDirectory('unrelated')
    const deps = dependencies([
      { sessionId: 'parent', running: false, agentAvailable: false },
      { sessionId: 'child', parentSessionId: 'parent', running: false, agentAvailable: false },
      { sessionId: 'unrelated', running: false, agentAvailable: false },
    ], new Map([
      ['parent', parentPath],
      ['child', childPath],
      ['unrelated', unrelatedPath],
    ]))

    const plan = await inspectArchivedSessions(deps)

    expect(plan.sessionIds).toEqual(['parent', 'child'])
    expect(plan.blocked).toEqual([])
    expect(plan.sessionDirectories.map(path => path.split(/[\\/]/).at(-1))).toEqual([
      'session-parent',
      'session-child',
    ])
  })

  it('permanently removes Session directories while preserving unrelated logs', async () => {
    const parentPath = await sessionDirectory('parent')
    const childPath = await sessionDirectory('child')
    const unrelatedPath = await sessionDirectory('unrelated')
    const deps = dependencies([
      { sessionId: 'parent', running: false, agentAvailable: false },
      { sessionId: 'child', parentSessionId: 'parent', running: false, agentAvailable: false },
      { sessionId: 'unrelated', running: false, agentAvailable: false },
    ], new Map([
      ['parent', parentPath],
      ['child', childPath],
      ['unrelated', unrelatedPath],
    ]))

    const result = await clearArchivedSessions(deps)

    await expect(readFile(parentPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(childPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(unrelatedPath)).resolves.toEqual(Buffer.from('{}\n'))
    expect(deps.detached).toEqual(['parent', 'child'])
    expect(deps.unarchived).toEqual(['parent'])
    expect(result).toMatchObject({ deletedSessionIds: ['parent', 'child'], failures: [] })
  })

  it('refuses the whole batch while any target Session still has activity', async () => {
    const parentPath = await sessionDirectory('parent')
    const childPath = await sessionDirectory('child')
    const deps = dependencies([
      { sessionId: 'parent', running: false, agentAvailable: false },
      { sessionId: 'child', parentSessionId: 'parent', running: true, agentAvailable: true },
    ], new Map([
      ['parent', parentPath],
      ['child', childPath],
    ]))

    const result = await clearArchivedSessions(deps)

    await expect(readFile(parentPath)).resolves.toEqual(Buffer.from('{}\n'))
    await expect(readFile(childPath)).resolves.toEqual(Buffer.from('{}\n'))
    expect(deps.detached).toEqual([])
    expect(result.deletedSessionIds).toEqual([])
    expect(result.blocked.join('\n')).toContain('child')
  })

  it('refuses non-JSONL storage instead of deleting an opaque backend artifact', async () => {
    const parentPath = await sessionDirectory('parent')
    const deps = {
      ...dependencies([
        { sessionId: 'parent', running: false, agentAvailable: false },
      ], new Map([['parent', parentPath]])),
      statSession: async () => ({
        location: { kind: 'sqlite', path: 'C:\\sessions\\sessions.sqlite' },
      }),
    }

    const result = await clearArchivedSessions(deps)

    await expect(readFile(parentPath)).resolves.toEqual(Buffer.from('{}\n'))
    expect(deps.detached).toEqual([])
    expect(deps.unarchived).toEqual([])
    expect(result.blocked.join('\n')).toContain('unsupported sqlite persistence')
  })

  it('refuses a persistence path outside the per-Session directory convention', async () => {
    const parentPath = await sessionDirectory('parent')
    const deps = {
      ...dependencies([
        { sessionId: 'parent', running: false, agentAvailable: false },
      ], new Map([['parent', parentPath]])),
      statSession: async () => ({
        location: { kind: 'jsonl', path: 'C:\\important\\data\\session-log.jsonl' },
      }),
    }

    const result = await clearArchivedSessions(deps)

    await expect(readFile(parentPath)).resolves.toEqual(Buffer.from('{}\n'))
    expect(deps.detached).toEqual([])
    expect(deps.unarchived).toEqual([])
    expect(result.blocked.join('\n')).toContain('unsafe persistence path')
  })
})
