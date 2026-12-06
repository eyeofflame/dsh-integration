import { rm } from 'node:fs/promises'

import type { LocationValidation, SessionLocation } from './paths.js'

export type { LocationValidation, SessionLocation } from './paths.js'

/** Whether a deletion request may stop running work or must refuse it. */
export type DeletionMode = 'safe' | 'force'

/** How one archived root group currently behaves. */
export type ArchiveGroupStatus = 'ready' | 'busy' | 'queued' | 'blocked'

/** One live or stored Session known to the roster. */
export interface RosterSession {
  readonly sessionId: string
  readonly parentSessionId?: string
  readonly origin?: 'subagent'
  readonly isSeeded?: boolean
  readonly running: boolean
  readonly live: boolean
  readonly agentAvailable: boolean
  readonly location?: SessionLocation
}

/** One member of an archive root's deletion group. */
export interface ArchiveMemberInspection {
  readonly sessionId: string
  readonly parentSessionId?: string
  readonly origin?: 'subagent'
  readonly running: boolean
  readonly live: boolean
  readonly agentAvailable: boolean
  readonly activity: readonly string[]
  readonly directory?: string
  readonly missing: boolean
  readonly reasons: readonly string[]
}

/** One archived root and every subagent descendant that must go with it. */
export interface ArchiveGroupInspection {
  readonly rootSessionId: string
  readonly members: readonly ArchiveMemberInspection[]
  readonly status: ArchiveGroupStatus
  readonly reasons: readonly string[]
}

/** Dependencies needed to inspect archived roots without mutating anything. */
export interface ArchiveCleanerDependencies {
  readonly archivedSessionIds: readonly string[]
  readonly roster: readonly RosterSession[]
  readonly queuedRoots: readonly string[]
  readonly activityOf: (sessionId: string) => Promise<readonly string[]>
  readonly validateLocation: (sessionId: string, location: SessionLocation | undefined) => Promise<LocationValidation>
  readonly removeDirectory: (directory: string) => Promise<void>
  readonly detachSession: (sessionId: string) => Promise<void>
  readonly unarchiveSession: (sessionId: string) => Promise<void>
}

/** Dependencies needed to execute a forced deletion. */
export interface ArchiveDeletionDependencies extends ArchiveCleanerDependencies {
  readonly stopActivity: (sessionId: string) => Promise<void>
  readonly waitQuiescent: (sessionIds: readonly string[], timeoutMs: number) => Promise<boolean>
  /** Final synchronous liveness check immediately before removing files. */
  readonly isLive: (sessionId: string) => boolean
}

/** Outcome for one archived root group. */
export interface GroupDeletionResult {
  readonly rootSessionId: string
  readonly status: 'deleted' | 'queued' | 'blocked' | 'failed'
  readonly deletedSessionIds: readonly string[]
  readonly queuedSessionIds: readonly string[]
  readonly reasons: readonly string[]
}

/** One group-level failure, retained for the existing API shape. */
export interface ArchiveDeletionFailure {
  readonly sessionId: string
  readonly message: string
}

/** Complete result of one safe or force deletion request. */
export interface ArchiveDeletionResult {
  readonly mode: DeletionMode
  readonly groups: readonly GroupDeletionResult[]
  readonly deletedSessionIds: readonly string[]
  readonly queuedSessionIds: readonly string[]
  readonly blocked: readonly string[]
  readonly failures: readonly ArchiveDeletionFailure[]
  readonly restartRequired: boolean
}

/** Options for executing a deletion plan. */
export interface ArchiveDeletionOptions {
  readonly mode: DeletionMode
  readonly forceStopTimeoutMs?: number
}

/**
 * Build the archived-root groups and classify each one. The closure follows
 * only `origin === 'subagent'` children: ordinary forks keep their own log and
 * must never be deleted with the source conversation.
 * @param deps - roster, activity, and path-validation seams.
 * @returns one group per archived root id, in archive order.
 */
export async function inspectArchiveGroups(
  deps: ArchiveCleanerDependencies,
): Promise<ArchiveGroupInspection[]> {
  const roster = new Map(deps.roster.map(entry => [entry.sessionId, entry]))
  const children = new Map<string, RosterSession[]>()
  for (const entry of deps.roster) {
    if (entry.origin !== 'subagent' || entry.parentSessionId === undefined) continue
    const list = children.get(entry.parentSessionId)
    if (list === undefined) children.set(entry.parentSessionId, [entry])
    else list.push(entry)
  }
  const queued = new Set(deps.queuedRoots)
  const roots = [...new Set(deps.archivedSessionIds)]
  const groups: ArchiveGroupInspection[] = []

  for (const rootSessionId of roots) {
    const members: RosterSession[] = []
    const root = roster.get(rootSessionId)
    members.push(root ?? {
      sessionId: rootSessionId,
      running: false,
      live: false,
      agentAvailable: false,
    })
    const pending = [...(children.get(rootSessionId) ?? [])]
    while (pending.length > 0) {
      const child = pending.shift()
      if (child === undefined || members.some(member => member.sessionId === child.sessionId)) continue
      members.push(child)
      pending.push(...(children.get(child.sessionId) ?? []))
    }

    const inspected: ArchiveMemberInspection[] = []
    const groupReasons: string[] = []
    for (const member of members) {
      const reasons: string[] = []
      let activity: readonly string[] = []
      try {
        activity = await deps.activityOf(member.sessionId)
      } catch (error: unknown) {
        reasons.push(`activity check failed: ${messageOf(error)}`)
      }
      if (member.running && !activity.includes('turn')) activity = [...activity, 'turn']

      let directory: string | undefined
      let missing = false
      try {
        const validation = await deps.validateLocation(member.sessionId, member.location)
        if (!validation.ok) reasons.push(validation.reason)
        else {
          missing = validation.missing
          if (validation.directory !== undefined) directory = validation.directory
        }
      } catch (error: unknown) {
        reasons.push(`path check failed: ${messageOf(error)}`)
      }

      inspected.push({
        sessionId: member.sessionId,
        ...member.parentSessionId === undefined ? {} : { parentSessionId: member.parentSessionId },
        ...member.origin === undefined ? {} : { origin: member.origin },
        running: member.running,
        live: member.live,
        agentAvailable: member.agentAvailable,
        activity,
        ...directory === undefined ? {} : { directory },
        missing,
        reasons,
      })
      for (const reason of reasons) groupReasons.push(`${member.sessionId}: ${reason}`)
    }

    let status: ArchiveGroupStatus
    if (groupReasons.length > 0) status = 'blocked'
    else if (queued.has(rootSessionId)) status = 'queued'
    else if (inspected.some(member => member.live || member.activity.length > 0)) status = 'busy'
    else status = 'ready'

    groups.push({
      rootSessionId,
      members: inspected,
      status,
      reasons: groupReasons,
    })
  }

  return groups
}

/**
 * Execute safe or forced deletion over inspected groups. Safe refuses any
 * group with live work; force stops every non-blocked group first, deletes the
 * quiescent groups, and queues groups that still have a live Session.
 * @param deps - inspection plus stop/wait seams.
 * @param groups - inspected groups from {@link inspectArchiveGroups}.
 * @param options - safe/force mode and the force stop deadline.
 * @returns per-group results and flattened compatibility fields.
 */
export async function deleteArchiveGroups(
  deps: ArchiveDeletionDependencies,
  groups: readonly ArchiveGroupInspection[],
  options: ArchiveDeletionOptions,
): Promise<ArchiveDeletionResult> {
  const timeoutMs = options.forceStopTimeoutMs ?? 5_000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error('forceStopTimeoutMs must be a positive integer')
  }

  if (options.mode === 'force') {
    const targetIds = [...new Set(groups
      .filter(group => group.status !== 'blocked')
      .flatMap(group => group.members.map(member => member.sessionId)))]
    await Promise.allSettled(targetIds.map(sessionId => deps.stopActivity(sessionId)))
    if (targetIds.length > 0) {
      try {
        await deps.waitQuiescent(targetIds, timeoutMs)
      } catch {
        // A failed quiescence probe is treated as "still active" below.
      }
    }
  }

  const results: GroupDeletionResult[] = []
  for (const group of groups) {
    if (group.status === 'blocked') {
      results.push({
        rootSessionId: group.rootSessionId,
        status: 'blocked',
        deletedSessionIds: [],
        queuedSessionIds: [],
        reasons: group.reasons,
      })
      continue
    }

    if (options.mode === 'safe') {
      if (group.status !== 'ready') {
        results.push({
          rootSessionId: group.rootSessionId,
          status: 'blocked',
          deletedSessionIds: [],
          queuedSessionIds: [],
          reasons: [`archived Session group is ${group.status}`],
        })
        continue
      }
      const becameLive = group.members.some(member => deps.isLive(member.sessionId))
      const becameActive = !becameLive && await hasActivity(deps, group)
      if (becameLive || becameActive) {
        results.push({
          rootSessionId: group.rootSessionId,
          status: 'blocked',
          deletedSessionIds: [],
          queuedSessionIds: [],
          reasons: [becameLive ? 'a Session became live during deletion' : 'running work started during deletion'],
        })
        continue
      }
      results.push(await removeGroup(deps, group))
      continue
    }

    const live = group.members.some(member => member.live || deps.isLive(member.sessionId))
    const active = live || await hasActivity(deps, group)
    if (active) {
      results.push({
        rootSessionId: group.rootSessionId,
        status: 'queued',
        deletedSessionIds: [],
        queuedSessionIds: group.members.map(member => member.sessionId),
        reasons: [live ? 'waiting for DSH to release the live Session' : 'waiting for running work to stop'],
      })
      continue
    }

    results.push(await removeGroup(deps, group))
  }

  const deletedSessionIds = [...new Set(results.flatMap(result => result.deletedSessionIds))]
  const queuedSessionIds = [...new Set(results.flatMap(result => result.queuedSessionIds))]
  const blocked = results
    .filter(result => result.status === 'blocked')
    .flatMap(result => result.reasons.length > 0 ? result.reasons : [`${result.rootSessionId}: blocked`])
  const failures = results
    .filter(result => result.status === 'failed')
    .map(result => ({ sessionId: result.rootSessionId, message: result.reasons.join('; ') }))
  const restartRequired = results.some(result => (
    result.status === 'queued' || (options.mode === 'force' && result.status === 'failed')
  ))

  return {
    mode: options.mode,
    groups: results,
    deletedSessionIds,
    queuedSessionIds,
    blocked,
    failures,
    restartRequired,
  }
}

/**
 * Remove one group's directories, detach its Sessions from every workspace,
 * and drop any archive entries. A failure leaves the group archived so a later
 * pass can retry; the group is never unarchived after a partial removal.
 */
async function removeGroup(
  deps: ArchiveDeletionDependencies,
  group: ArchiveGroupInspection,
): Promise<GroupDeletionResult> {
  const directories = [...new Set(group.members
    .map(member => member.directory)
    .filter((directory): directory is string => directory !== undefined))]
  const reasons: string[] = []

  for (const directory of directories) {
    try {
      await deps.removeDirectory(directory)
    } catch (error: unknown) {
      reasons.push(`${directory}: ${messageOf(error)}`)
    }
  }

  if (reasons.length === 0) {
    for (const member of group.members) {
      try {
        await deps.detachSession(member.sessionId)
      } catch (error: unknown) {
        reasons.push(`${member.sessionId}: detach failed: ${messageOf(error)}`)
      }
    }
  }

  if (reasons.length === 0) {
    for (const member of group.members) {
      try {
        await deps.unarchiveSession(member.sessionId)
      } catch (error: unknown) {
        reasons.push(`${member.sessionId}: unarchive failed: ${messageOf(error)}`)
      }
    }
  }

  if (reasons.length > 0) {
    return {
      rootSessionId: group.rootSessionId,
      status: 'failed',
      deletedSessionIds: [],
      queuedSessionIds: [],
      reasons,
    }
  }

  return {
    rootSessionId: group.rootSessionId,
    status: 'deleted',
    deletedSessionIds: group.members.map(member => member.sessionId),
    queuedSessionIds: [],
    reasons: [],
  }
}

/** Re-read activity after the stop request so queued work is not deleted under a live driver. */
async function hasActivity(
  deps: ArchiveDeletionDependencies,
  group: ArchiveGroupInspection,
): Promise<boolean> {
  for (const member of group.members) {
    try {
      if ((await deps.activityOf(member.sessionId)).length > 0) return true
    } catch {
      return true
    }
  }
  return false
}

/**
 * Remove one per-Session directory. `ENOENT` means an earlier attempt already
 * finished; Windows sharing violations are retried by Node's `rm` options.
 * @param directory - validated real Session directory.
 */
export async function removeSessionDirectory(directory: string): Promise<void> {
  try {
    await rm(directory, { recursive: true, force: false, maxRetries: 3, retryDelay: 100 })
  } catch (error: unknown) {
    if (isNotFound(error)) return
    throw error
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && 'code' in error && error.code === 'ENOENT'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
