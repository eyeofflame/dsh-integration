import { rm } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

export interface DeletionSessionSummary {
  readonly sessionId: string
  readonly parentSessionId?: string
  readonly running: boolean
  readonly agentAvailable: boolean
}

export interface SessionLocation {
  readonly kind: string
  readonly path: string
}

export interface ArchiveCleanerDependencies {
  readonly archivedSessionIds: readonly string[]
  readonly summaries: readonly DeletionSessionSummary[]
  readonly statSession: (sessionId: string) => Promise<{ readonly location?: SessionLocation } | undefined>
  readonly detachSession: (sessionId: string) => Promise<void>
  readonly unarchiveSession: (sessionId: string) => Promise<void>
}

export interface ArchiveDeletionPlan {
  readonly sessionIds: readonly string[]
  readonly archivedSessionIds: readonly string[]
  readonly sessionDirectories: readonly string[]
  readonly blocked: readonly string[]
}

export interface ArchiveDeletionFailure {
  readonly sessionId: string
  readonly message: string
}

export interface ArchiveDeletionResult {
  readonly deletedSessionIds: readonly string[]
  readonly blocked: readonly string[]
  readonly failures: readonly ArchiveDeletionFailure[]
}

export async function inspectArchivedSessions(deps: ArchiveCleanerDependencies): Promise<ArchiveDeletionPlan> {
  const summaries = new Map(deps.summaries.map(summary => [summary.sessionId, summary]))
  const targets = new Set(deps.archivedSessionIds)
  const blocked: string[] = []

  let changed = true
  while (changed) {
    changed = false
    for (const summary of deps.summaries) {
      if (summary.parentSessionId === undefined || !targets.has(summary.parentSessionId)) continue
      if (targets.has(summary.sessionId)) continue
      targets.add(summary.sessionId)
      changed = true
    }
  }

  const directories = new Set<string>()
  for (const sessionId of targets) {
    const summary = summaries.get(sessionId)
    if (summary?.running === true || summary?.agentAvailable === true) {
      blocked.push(`Session ${sessionId} is still active`)
      continue
    }
    const snapshot = await deps.statSession(sessionId)
    const location = snapshot?.location
    if (location === undefined) continue
    if (location.kind !== 'jsonl') {
      blocked.push(`Session ${sessionId} uses unsupported ${location.kind} persistence`)
      continue
    }
    const directory = dirname(location.path)
    if (!basename(directory).startsWith('session-')) {
      blocked.push(`Session ${sessionId} has an unsafe persistence path`)
      continue
    }
    directories.add(directory)
  }

  return {
    sessionIds: [...targets],
    archivedSessionIds: [...new Set(deps.archivedSessionIds)],
    sessionDirectories: [...directories],
    blocked,
  }
}

export async function clearArchivedSessions(deps: ArchiveCleanerDependencies): Promise<ArchiveDeletionResult> {
  const plan = await inspectArchivedSessions(deps)
  if (plan.blocked.length > 0) {
    return { deletedSessionIds: [], blocked: plan.blocked, failures: [] }
  }

  const deletedSessionIds: string[] = []
  const failures: ArchiveDeletionFailure[] = []
  const removedDirectories = new Set<string>()
  const summaries = new Map(deps.summaries.map(summary => [summary.sessionId, summary]))

  for (const sessionId of plan.sessionIds) {
    const snapshot = await deps.statSession(sessionId)
    const location = snapshot?.location
    try {
      if (location !== undefined) {
        const directory = dirname(location.path)
        if (!removedDirectories.has(directory)) {
          await rm(directory, { recursive: true, force: false })
          removedDirectories.add(directory)
        }
      }
      await deps.detachSession(sessionId)
      deletedSessionIds.push(sessionId)
    } catch (error: unknown) {
      failures.push({ sessionId, message: messageOf(error) })
    }
  }

  const deleted = new Set(deletedSessionIds)
  for (const sessionId of plan.archivedSessionIds) {
    if (!deleted.has(sessionId) && summaries.has(sessionId)) continue
    try {
      await deps.unarchiveSession(sessionId)
    } catch (error: unknown) {
      failures.push({ sessionId, message: `archive cleanup failed: ${messageOf(error)}` })
    }
  }

  return { deletedSessionIds, blocked: [], failures }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
