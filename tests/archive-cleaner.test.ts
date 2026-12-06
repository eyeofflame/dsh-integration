import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  deleteArchiveGroups,
  inspectArchiveGroups,
  type ArchiveDeletionDependencies,
  type RosterSession,
} from '../src/archive-cleaner/core.js'
import { validateSessionLocation } from '../src/archive-cleaner/paths.js'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

interface Fixture {
  readonly root: string
  readonly paths: ReadonlyMap<string, string>
}

async function sessionFixture(ids: readonly string[]): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-cleaner-'))
  roots.push(root)
  const project = join(root, '--project--')
  await mkdir(project)
  const paths = new Map<string, string>()
  for (const id of ids) {
    const directory = join(project, id)
    await mkdir(directory)
    const file = join(directory, 'session.v4.jsonl')
    await writeFile(file, '{}\n')
    paths.set(id, file)
  }
  return { root, paths }
}

function entry(id: string, overrides: Partial<RosterSession> = {}): RosterSession {
  return {
    sessionId: id,
    running: false,
    live: false,
    agentAvailable: false,
    ...overrides,
  }
}

function located(entryValue: RosterSession, fixture: Fixture): RosterSession {
  const path = fixture.paths.get(entryValue.sessionId)
  return path === undefined ? entryValue : { ...entryValue, location: { kind: 'jsonl', path } }
}

interface TestDependencies extends ArchiveDeletionDependencies {
  readonly removed: string[]
  readonly detached: string[]
  readonly unarchived: string[]
  readonly stopped: string[]
}

function dependencies(
  fixture: Fixture,
  roster: readonly RosterSession[],
  archivedSessionIds: readonly string[],
  options: {
    queuedRoots?: readonly string[]
    activity?: (sessionId: string) => readonly string[]
    stop?: (sessionId: string) => void
    waitQuiescent?: () => Promise<boolean>
    removeDirectory?: (directory: string) => Promise<void>
    isLive?: (sessionId: string) => boolean
  } = {},
): TestDependencies {
  const removed: string[] = []
  const detached: string[] = []
  const unarchived: string[] = []
  const stopped: string[] = []
  return {
    archivedSessionIds,
    roster,
    queuedRoots: options.queuedRoots ?? [],
    activityOf: async sessionId => options.activity?.(sessionId) ?? [],
    validateLocation: (sessionId, location) => validateSessionLocation(fixture.root, sessionId, location),
    removeDirectory: async (directory) => {
      if (options.removeDirectory !== undefined) {
        await options.removeDirectory(directory)
        return
      }
      removed.push(directory)
      await rm(directory, { recursive: true, force: true })
    },
    detachSession: async (sessionId) => { detached.push(sessionId) },
    unarchiveSession: async (sessionId) => { unarchived.push(sessionId) },
    stopActivity: async (sessionId) => {
      stopped.push(sessionId)
      options.stop?.(sessionId)
    },
    waitQuiescent: async () => options.waitQuiescent?.() ?? true,
    isLive: sessionId => options.isLive?.(sessionId) ?? false,
    removed,
    detached,
    unarchived,
    stopped,
  }
}

describe('archive group inspection', () => {
  it('includes subagent descendants but never ordinary forks', async () => {
    const fixture = await sessionFixture(['parent', 'child', 'fork', 'unrelated'])
    const roster = [
      located(entry('parent'), fixture),
      located(entry('child', { parentSessionId: 'parent', origin: 'subagent' }), fixture),
      located(entry('fork', { parentSessionId: 'parent', isSeeded: true }), fixture),
      located(entry('unrelated'), fixture),
    ]
    const deps = dependencies(fixture, roster, ['parent'])

    const groups = await inspectArchiveGroups(deps)

    expect(groups).toHaveLength(1)
    expect(groups[0]?.members.map(member => member.sessionId)).toEqual(['parent', 'child'])
    expect(groups[0]?.status).toBe('ready')
    expect(groups[0]?.reasons).toEqual([])
  })

  it('includes a stale archived root so its archive entry can be removed', async () => {
    const fixture = await sessionFixture([])
    const deps = dependencies(fixture, [], ['missing-root'])

    const groups = await inspectArchiveGroups(deps)

    expect(groups).toEqual([{
      rootSessionId: 'missing-root',
      members: [{
        sessionId: 'missing-root',
        running: false,
        live: false,
        agentAvailable: false,
        activity: [],
        missing: true,
        reasons: [],
      }],
      status: 'ready',
      reasons: [],
    }])
  })
})

describe('archived Session deletion', () => {
  it('permanently removes a root with its subagent descendants and preserves forks', async () => {
    const fixture = await sessionFixture(['parent', 'child', 'fork'])
    const roster = [
      located(entry('parent'), fixture),
      located(entry('child', { parentSessionId: 'parent', origin: 'subagent' }), fixture),
      located(entry('fork', { parentSessionId: 'parent', isSeeded: true }), fixture),
    ]
    const deps = dependencies(fixture, roster, ['parent'])
    const groups = await inspectArchiveGroups(deps)

    const result = await deleteArchiveGroups(deps, groups, { mode: 'safe' })

    await expect(readFile(fixture.paths.get('parent')!)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(fixture.paths.get('child')!)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(fixture.paths.get('fork')!)).resolves.toEqual(Buffer.from('{}\n'))
    expect(deps.detached).toEqual(['parent', 'child'])
    expect(deps.unarchived).toEqual(['parent', 'child'])
    expect(result).toMatchObject({
      mode: 'safe',
      deletedSessionIds: ['parent', 'child'],
      queuedSessionIds: [],
      blocked: [],
      failures: [],
      restartRequired: false,
    })
  })

  it('does not let one busy group block a ready group in safe mode', async () => {
    const fixture = await sessionFixture(['busy', 'ready'])
    const roster = [
      located(entry('busy', { live: true, agentAvailable: true, running: true }), fixture),
      located(entry('ready'), fixture),
    ]
    const deps = dependencies(fixture, roster, ['busy', 'ready'])
    const groups = await inspectArchiveGroups(deps)
    expect(groups.map(group => group.status)).toEqual(['busy', 'ready'])

    const result = await deleteArchiveGroups(deps, groups, { mode: 'safe' })

    await expect(readFile(fixture.paths.get('busy')!)).resolves.toEqual(Buffer.from('{}\n'))
    await expect(readFile(fixture.paths.get('ready')!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(result.deletedSessionIds).toEqual(['ready'])
    expect(result.groups.find(group => group.rootSessionId === 'busy')?.status).toBe('blocked')
    expect(result.blocked.join('\n')).toContain('busy')
  })

  it('stops work and deletes a quiescent group in force mode', async () => {
    const fixture = await sessionFixture(['busy'])
    const roster = [located(entry('busy', { running: true }), fixture)]
    let running = true
    const deps = dependencies(fixture, roster, ['busy'], {
      activity: () => running ? ['job'] : [],
      stop: () => { running = false },
      waitQuiescent: async () => true,
    })
    const groups = await inspectArchiveGroups(deps)
    expect(groups[0]?.status).toBe('busy')

    const result = await deleteArchiveGroups(deps, groups, {
      mode: 'force',
      forceStopTimeoutMs: 1_000,
    })

    await expect(readFile(fixture.paths.get('busy')!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(deps.stopped).toEqual(['busy'])
    expect(result).toMatchObject({
      mode: 'force',
      deletedSessionIds: ['busy'],
      queuedSessionIds: [],
      restartRequired: false,
    })
  })

  it('queues a group with a live Agent and leaves its files in place', async () => {
    const fixture = await sessionFixture(['live', 'idle'])
    const roster = [
      located(entry('live', { live: true, agentAvailable: true }), fixture),
      located(entry('idle'), fixture),
    ]
    const deps = dependencies(fixture, roster, ['live', 'idle'])
    const groups = await inspectArchiveGroups(deps)

    const result = await deleteArchiveGroups(deps, groups, {
      mode: 'force',
      forceStopTimeoutMs: 1_000,
    })

    await expect(readFile(fixture.paths.get('live')!)).resolves.toEqual(Buffer.from('{}\n'))
    await expect(readFile(fixture.paths.get('idle')!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(result.groups.find(group => group.rootSessionId === 'live')?.status).toBe('queued')
    expect(result.groups.find(group => group.rootSessionId === 'idle')?.status).toBe('deleted')
    expect(result.queuedSessionIds).toEqual(['live'])
    expect(result.restartRequired).toBe(true)
    expect(deps.unarchived).toEqual(['idle'])
  })

  it('refuses an unsupported persistence backend even in force mode', async () => {
    const fixture = await sessionFixture(['parent'])
    const roster = [
      {
        ...entry('parent'),
        location: { kind: 'sqlite', path: join(fixture.root, 'sessions.sqlite') },
      },
    ]
    const deps = dependencies(fixture, roster, ['parent'])
    const groups = await inspectArchiveGroups(deps)
    expect(groups[0]?.status).toBe('blocked')

    const result = await deleteArchiveGroups(deps, groups, { mode: 'force' })

    await expect(readFile(fixture.paths.get('parent')!)).resolves.toEqual(Buffer.from('{}\n'))
    expect(deps.stopped).toEqual([])
    expect(deps.detached).toEqual([])
    expect(result.blocked.join('\n')).toContain('unsupported sqlite persistence')
  })

  it('rechecks liveness immediately before safe removal', async () => {
    const fixture = await sessionFixture(['parent'])
    const roster = [located(entry('parent'), fixture)]
    const deps = dependencies(fixture, roster, ['parent'], { isLive: () => true })
    const groups = await inspectArchiveGroups(deps)
    expect(groups[0]?.status).toBe('ready')

    const result = await deleteArchiveGroups(deps, groups, { mode: 'safe' })

    await expect(readFile(fixture.paths.get('parent')!)).resolves.toEqual(Buffer.from('{}\n'))
    expect(result.groups[0]).toMatchObject({
      status: 'blocked',
      reasons: ['a Session became live during deletion'],
    })
    expect(deps.detached).toEqual([])
  })

  it('keeps a group archived when directory removal fails', async () => {
    const fixture = await sessionFixture(['parent'])
    const roster = [located(entry('parent'), fixture)]
    const deps = dependencies(fixture, roster, ['parent'], {
      removeDirectory: async () => { throw new Error('sharing violation') },
    })
    const groups = await inspectArchiveGroups(deps)

    const result = await deleteArchiveGroups(deps, groups, { mode: 'safe' })

    await expect(readFile(fixture.paths.get('parent')!)).resolves.toEqual(Buffer.from('{}\n'))
    expect(deps.detached).toEqual([])
    expect(deps.unarchived).toEqual([])
    expect(result.failures).toEqual([{ sessionId: 'parent', message: expect.stringContaining('sharing violation') }])
    expect(result.deletedSessionIds).toEqual([])
  })
})
