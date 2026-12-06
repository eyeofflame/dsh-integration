import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Maximum archived roots retained in the pending-deletion manifest. */
export const MAX_PENDING_ROOTS = 10_000

const VERSION = 1

/** Pending manifest read result; a malformed manifest is reported, never acted on. */
export interface PendingRootsRead {
  readonly roots: readonly string[]
  readonly error?: string
}

/**
 * Read the roots queued for forced deletion. A missing file means no work; a
 * malformed file is fail-closed and reported so the caller can refuse a new
 * force request instead of silently discarding the old queue.
 * @param file - absolute manifest path.
 * @returns the queued root ids, or an error describing why the file is unusable.
 */
export async function readPendingRoots(file: string): Promise<PendingRootsRead> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error: unknown) {
    if (isNotFound(error)) return { roots: [] }
    return { roots: [], error: messageOf(error) }
  }

  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error: unknown) {
    return { roots: [], error: `invalid JSON: ${messageOf(error)}` }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { roots: [], error: 'pending deletions is not an object' }
  }
  const record = value as Record<string, unknown>
  if (record['version'] !== VERSION) {
    return { roots: [], error: `unsupported pending-deletion version ${String(record['version'])}` }
  }
  const entries = record['roots']
  if (!Array.isArray(entries)) {
    return { roots: [], error: 'pending deletions has no roots array' }
  }
  if (entries.length > MAX_PENDING_ROOTS) {
    return { roots: [], error: `pending deletions has too many roots (${entries.length})` }
  }

  const roots: string[] = []
  for (const entry of entries) {
    if (typeof entry !== 'string' || entry.length === 0) {
      return { roots: [], error: 'pending root is not a non-empty string' }
    }
    if (!roots.includes(entry)) roots.push(entry)
  }
  return { roots }
}

/**
 * Atomically replace the pending-deletion manifest. An empty set removes the
 * file so a clean profile has no queue.
 * @param file - absolute manifest path.
 * @param roots - archived root ids still waiting for deletion.
 */
export async function writePendingRoots(file: string, roots: readonly string[]): Promise<void> {
  const unique = [...new Set(roots)]
  if (unique.length > MAX_PENDING_ROOTS) {
    throw new Error(`pending deletions exceeds ${MAX_PENDING_ROOTS} roots`)
  }
  if (unique.length === 0) {
    await rm(file, { force: true })
    return
  }

  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  try {
    await writeFile(
      temporary,
      JSON.stringify({ version: VERSION, roots: unique, updatedAt: new Date().toISOString() }),
      { encoding: 'utf8', flag: 'wx', mode: 0o600 },
    )
    await rename(temporary, file)
  } catch (error: unknown) {
    // Preserve the original failure; temporary-file cleanup is best-effort.
    await rm(temporary, { force: true }).catch(() => {})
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
