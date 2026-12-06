import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-client-connection'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'

import {
  deleteArchiveGroups,
  inspectArchiveGroups,
  removeSessionDirectory,
  type ArchiveDeletionDependencies,
  type ArchiveDeletionResult,
  type RosterSession,
} from './core.js'
import { readPendingRoots, writePendingRoots } from './pending.js'
import { validateSessionLocation } from './paths.js'

export const name = 'dsh-efm-integration-archive-cleaner'
export const inject = [
  'webServer',
  'connection',
  'workspaceRegistry',
  'sessionPersistence',
  'sessions',
  'agents',
]

export interface Config {
  /** JSONL session root; defaults to `dshHomePath('sessions')`. */
  sessionsRoot?: string
  /** Deadline for forced work to stop before a group is queued for restart. */
  forceStopTimeoutMs?: number
}

const ROUTE = '/plugins/dsh-efm-integration/archived-sessions'
const CONFIRM_HEADER = 'x-dsh-efm-integration-confirm'
const SAFE_CONFIRM_VALUE = 'DELETE_ALL_ARCHIVED'
const FORCE_CONFIRM_VALUE = 'FORCE_DELETE_ARCHIVED'
const DEFAULT_FORCE_STOP_TIMEOUT_MS = 5_000
const QUEUE_POLL_INTERVAL_MS = 100

/**
 * Rewrite the archived-session cleaner around DSH's archive lifecycle. Safe
 * deletion removes only idle groups; force stops work first, deletes groups
 * with no live Session, and queues live groups until DSH releases them.
 * @param ctx - plugin context carrying the web route and Session services.
 * @param config - sessions root and force-stop deadline.
 */
export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  if (config.sessionsRoot !== undefined && config.sessionsRoot.trim().length === 0) {
    throw new Error('sessionsRoot must not be empty')
  }
  const sessionsRoot = config.sessionsRoot === undefined
    ? dshHomePath('sessions')
    : resolve(config.sessionsRoot)
  const forceStopTimeoutMs = config.forceStopTimeoutMs ?? DEFAULT_FORCE_STOP_TIMEOUT_MS
  if (!Number.isInteger(forceStopTimeoutMs) || forceStopTimeoutMs < 1) {
    throw new Error('forceStopTimeoutMs must be a positive integer')
  }

  const pendingFile = dshHomePath('plugins', 'dsh-efm-integration', 'pending-deletions.json')
  let pendingRoots = new Set<string>()
  let pendingError: string | undefined
  const loaded = await readPendingRoots(pendingFile)
  if (loaded.error === undefined) pendingRoots = new Set(loaded.roots)
  else {
    pendingError = loaded.error
    ctx.logger.warn(`archive-cleaner: pending deletion manifest is unusable: ${loaded.error}`)
  }

  const internalUnarchives = new Set<string>()
  const deletingSessions = new Set<string>()
  const unarchive = async (sessionId: string): Promise<void> => {
    internalUnarchives.add(sessionId)
    try {
      await ctx.workspaceRegistry.unarchiveSession(sessionId as SessionId)
    } finally {
      internalUnarchives.delete(sessionId)
    }
  }

  ctx.on('workspace/session-unarchiving', ({ sessionId }) => {
    const id = String(sessionId)
    if (internalUnarchives.has(id)) return
    if (pendingRoots.has(id)) throw new Error(`session "${id}" is queued for forced deletion`)
    if (deletingSessions.has(id)) throw new Error(`session "${id}" is being deleted`)
  })

  let queue: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task)
    queue = run.catch(() => {})
    return run
  }

  const addPendingRoots = async (roots: readonly string[]): Promise<void> => {
    const next = new Set(pendingRoots)
    for (const root of roots) next.add(root)
    if (next.size === pendingRoots.size) return
    await writePendingRoots(pendingFile, [...next])
    pendingRoots = next
  }
  const removePendingRoots = async (roots: readonly string[]): Promise<void> => {
    const next = new Set(pendingRoots)
    for (const root of roots) next.delete(root)
    if (next.size === pendingRoots.size) return
    await writePendingRoots(pendingFile, [...next])
    pendingRoots = next
  }

  const buildDependencies = async (
    roots: readonly string[],
    signal: AbortSignal,
  ): Promise<ArchiveDeletionDependencies> => {
    const roster = await buildRoster(ctx, signal)
    return {
      archivedSessionIds: roots,
      roster,
      queuedRoots: [...pendingRoots],
      activityOf: async (sessionId: string) => {
        const items = await ctx.waterfall(
          'workspace/session-activity',
          { sessionId: sessionId as SessionId },
          () => Promise.resolve([]),
        )
        return items.map(item => item.kind)
      },
      validateLocation: (sessionId, location) => validateSessionLocation(sessionsRoot, sessionId, location),
      removeDirectory: removeSessionDirectory,
      detachSession: async (sessionId: string) => {
        await detachSession(ctx, sessionId)
      },
      unarchiveSession: unarchive,
      stopActivity: async (sessionId: string) => {
        try {
          await ctx.parallel('workspace/session-stop', { sessionId: sessionId as SessionId })
        } catch (error: unknown) {
          ctx.logger.warn(`archive-cleaner: stopping session "${sessionId}" failed: ${messageOf(error)}`)
          throw error
        }
      },
      waitQuiescent: (sessionIds, timeoutMs) => waitQuiescent(ctx, sessionIds, timeoutMs),
      isLive: (sessionId: string) => (
        ctx.sessions.get(sessionId as SessionId) !== undefined
        || ctx.agents.get(sessionId as SessionId) !== undefined
      ),
    }
  }

  const processPending = async (): Promise<void> => {
    if (pendingError !== undefined || pendingRoots.size === 0) return
    const roots = [...pendingRoots]
    const deps = await buildDependencies(roots, AbortSignal.timeout(30_000))
    const groups = await inspectArchiveGroups(deps)
    const result = await deleteArchiveGroups(deps, groups, {
      mode: 'force',
      forceStopTimeoutMs,
    })
    const clear: string[] = []
    for (const group of result.groups) {
      if (group.status === 'deleted' || group.status === 'blocked') {
        clear.push(group.rootSessionId)
        if (group.status === 'blocked') {
          ctx.logger.warn(`archive-cleaner: forced deletion blocked for ${group.rootSessionId}: ${group.reasons.join('; ')}`)
        }
      } else if (group.status === 'failed') {
        ctx.logger.warn(`archive-cleaner: forced deletion failed for ${group.rootSessionId}: ${group.reasons.join('; ')}`)
      }
    }
    await removePendingRoots(clear)
  }

  if (pendingError === undefined) {
    try {
      await processPending()
    } catch (error: unknown) {
      ctx.logger.warn(`archive-cleaner: pending deletion cleanup failed: ${messageOf(error)}`)
    }
    try {
      await pruneStaleArchivedSessions(ctx, pendingRoots, unarchive)
    } catch (error: unknown) {
      ctx.logger.warn(`archive-cleaner: stale archive cleanup failed: ${messageOf(error)}`)
    }
  }

  let retrying: Promise<void> | undefined
  const retryPending = (): void => {
    if (pendingError !== undefined || pendingRoots.size === 0 || retrying !== undefined) return
    retrying = exclusive(async () => {
      try {
        await processPending()
      } catch (error: unknown) {
        ctx.logger.warn(`archive-cleaner: deferred deletion failed: ${messageOf(error)}`)
      } finally {
        retrying = undefined
      }
    })
  }
  ctx.on('agent/disposed', retryPending)
  ctx.on('session/disposed', retryPending)

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const rejection = ctx.connection.requestRejection(req)
      if (rejection !== undefined) {
        writeText(res, rejection, rejection === 401 ? 'unauthorized' : 'forbidden')
        return
      }

      if (req.method === 'GET') {
        const deps = await buildDependencies(
          ctx.workspaceRegistry.archivedSessionIds.map(String),
          AbortSignal.timeout(30_000),
        )
        const groups = await inspectArchiveGroups(deps)
        const blocked = groups
          .filter(group => group.status === 'blocked')
          .flatMap(group => group.reasons.length > 0 ? group.reasons : [`${group.rootSessionId}: blocked`])
        writeJson(res, 200, {
          count: new Set(groups.flatMap(group => group.members.map(member => member.sessionId))).size,
          archivedCount: groups.length,
          blocked,
          sessionsRoot,
          groups,
          queuedRoots: [...pendingRoots],
          restartRequired: pendingRoots.size > 0,
          ...pendingError === undefined ? {} : { pendingError },
        })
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

      const rawConfirm = req.headers[CONFIRM_HEADER]
      const confirm = Array.isArray(rawConfirm) ? rawConfirm[0] : rawConfirm
      let mode: 'safe' | 'force'
      if (confirm === SAFE_CONFIRM_VALUE) mode = 'safe'
      else if (confirm === FORCE_CONFIRM_VALUE) mode = 'force'
      else {
        writeJson(res, 400, { error: 'explicit delete confirmation required' })
        return
      }
      if (mode === 'force' && pendingError !== undefined) {
        writeJson(res, 409, {
          error: `pending deletion manifest is unusable: ${pendingError}`,
        })
        return
      }

      const result = await exclusive(async () => {
        const roots = ctx.workspaceRegistry.archivedSessionIds.map(String)
        const deps = await buildDependencies(roots, AbortSignal.timeout(30_000))
        const groups = await inspectArchiveGroups(deps)
        const deletable = groups.filter(group => mode === 'force'
          ? group.status !== 'blocked'
          : group.status === 'ready')
        const intended = deletable.map(group => group.rootSessionId)
        const targetSessions = deletable.flatMap(group => group.members.map(member => member.sessionId))
        for (const sessionId of targetSessions) deletingSessions.add(sessionId)
        try {
          if (mode === 'force' && intended.length > 0) await addPendingRoots(intended)

          const outcome = await deleteArchiveGroups(deps, groups, {
            mode,
            forceStopTimeoutMs,
          })
          if (mode === 'force') {
            try {
              await removePendingRoots(outcome.groups
                .filter(group => group.status === 'deleted' || group.status === 'blocked')
                .map(group => group.rootSessionId))
            } catch (error: unknown) {
              ctx.logger.warn(`archive-cleaner: could not update pending deletions: ${messageOf(error)}`)
            }
          }
          return outcome
        } finally {
          for (const sessionId of targetSessions) deletingSessions.delete(sessionId)
        }
      })

      const status = result.deletedSessionIds.length > 0 || result.queuedSessionIds.length > 0
        ? 200
        : result.blocked.length > 0 ? 409 : 200
      writeJson(res, status, {
        ...responseBody(result),
        queuedRoots: [...pendingRoots],
      })
    } catch (error: unknown) {
      writeJson(res, 500, { error: messageOf(error) })
    }
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: ROUTE, handler }),
    'dsh-efm-integration: archived Session cleaner route',
  )
}

/** Build the complete Session roster from persistence plus live registries. */
async function buildRoster(ctx: Context, signal: AbortSignal): Promise<RosterSession[]> {
  const byId = new Map<string, RosterSession>()
  for (const snapshot of await ctx.sessionPersistence.list({ signal })) {
    const header = snapshot.header
    const sessionId = String(header.id)
    byId.set(sessionId, {
      sessionId,
      ...header.parentSession === undefined ? {} : { parentSessionId: String(header.parentSession) },
      ...header.origin === undefined ? {} : { origin: header.origin },
      isSeeded: header.isSeeded,
      running: false,
      live: false,
      agentAvailable: false,
      ...snapshot.location === undefined ? {} : { location: snapshot.location },
    })
  }

  for (const session of ctx.sessions.list()) {
    const sessionId = String(session.id)
    const agent = ctx.agents.get(session.id)
    const existing = byId.get(sessionId)
    byId.set(sessionId, {
      sessionId,
      ...session.header.parentSession === undefined ? {} : { parentSessionId: String(session.header.parentSession) },
      ...session.header.origin === undefined ? {} : { origin: session.header.origin },
      isSeeded: session.header.isSeeded,
      running: agent?.status === 'running',
      live: true,
      agentAvailable: agent !== undefined,
      ...existing?.location === undefined ? {} : { location: existing.location },
    })
  }

  for (const agent of ctx.agents.list()) {
    const sessionId = String(agent.id)
    const existing = byId.get(sessionId)
    if (existing?.live === true) continue
    byId.set(sessionId, {
      sessionId,
      ...agent.session.header.parentSession === undefined ? {} : { parentSessionId: String(agent.session.header.parentSession) },
      ...agent.session.header.origin === undefined ? {} : { origin: agent.session.header.origin },
      isSeeded: agent.session.header.isSeeded,
      running: agent.status === 'running',
      live: true,
      agentAvailable: true,
      ...existing?.location === undefined ? {} : { location: existing.location },
    })
  }

  return [...byId.values()]
}

/** Remove one Session id from every workspace that still accounts for it. */
async function detachSession(ctx: Context, sessionId: string): Promise<void> {
  const id = sessionId as SessionId
  for (const workspace of ctx.workspaceRegistry.list()) {
    if (workspace.sessionIds.includes(id)) await workspace.detachSession(id)
  }
}

/** Poll all archive-admission providers until every target reports idle. */
async function waitQuiescent(
  ctx: Context,
  sessionIds: readonly string[],
  timeoutMs: number,
): Promise<boolean> {
  if (sessionIds.length === 0) return true
  const deadline = Date.now() + timeoutMs
  while (true) {
    const probes = await Promise.allSettled(sessionIds.map(async (sessionId) => {
      const items = await ctx.waterfall(
        'workspace/session-activity',
        { sessionId: sessionId as SessionId },
        () => Promise.resolve([]),
      )
      return items.length
    }))
    const active = probes.some(probe => probe.status === 'rejected' || probe.value > 0)
    if (!active) return true
    if (Date.now() >= deadline) return false
    await delay(QUEUE_POLL_INTERVAL_MS)
  }
}

/** Drop archive entries whose Session is neither live nor stored any more. */
async function pruneStaleArchivedSessions(
  ctx: Context,
  queued: ReadonlySet<string>,
  unarchive: (sessionId: string) => Promise<void>,
): Promise<void> {
  const roster = await buildRoster(ctx, AbortSignal.timeout(30_000))
  const known = new Set(roster.map(entry => entry.sessionId))
  for (const sessionId of ctx.workspaceRegistry.archivedSessionIds.map(String)) {
    if (queued.has(sessionId) || known.has(sessionId)) continue
    try {
      await detachSession(ctx, sessionId)
      await unarchive(sessionId)
    } catch (error: unknown) {
      ctx.logger.warn(`archive-cleaner: could not prune stale archive entry "${sessionId}": ${messageOf(error)}`)
    }
  }
}

function responseBody(result: ArchiveDeletionResult): Record<string, unknown> {
  return {
    mode: result.mode,
    deletedSessionIds: result.deletedSessionIds,
    queuedSessionIds: result.queuedSessionIds,
    blocked: result.blocked,
    failures: result.failures,
    groups: result.groups,
    restartRequired: result.restartRequired,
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
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function writeJson(res: ServerResponse, status: number, value: unknown): void {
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
