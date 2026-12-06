import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** Physical artifact location reported by session persistence. */
export interface SessionLocation {
  readonly kind: string
  readonly path: string
}

/** Result of checking one stored Session artifact against the configured root. */
export type LocationValidation =
  | {
    readonly ok: true
    /** Whether the artifact directory no longer exists; there is nothing to remove. */
    readonly missing: boolean
    /** Real path of the per-Session directory when it still exists. */
    readonly directory?: string
  }
  | { readonly ok: false; readonly reason: string }

/**
 * Validate that a persistence location is one JSONL Session directory directly
 * under the configured sessions root. A missing artifact directory is safe to
 * treat as already deleted; an existing artifact outside the root is not.
 * @param sessionsRoot - the JSONL backend's configured root directory.
 * @param location - the artifact location reported by session persistence.
 * @returns the validated real directory, a missing marker, or a refusal reason.
 */
export async function validateSessionLocation(
  sessionsRoot: string,
  location: SessionLocation | undefined,
): Promise<LocationValidation> {
  if (location === undefined) return { ok: true, missing: true }
  if (location.kind !== 'jsonl') {
    return { ok: false, reason: `unsupported ${location.kind} persistence` }
  }

  const file = resolve(location.path)
  const directory = dirname(file)

  let root: string
  try {
    root = await realpath(resolve(sessionsRoot))
    const info = await stat(root)
    if (!info.isDirectory()) return { ok: false, reason: 'sessions root is not a directory' }
  } catch (error: unknown) {
    if (isNotFound(error)) return { ok: false, reason: 'sessions root does not exist' }
    throw error
  }

  let resolvedDirectory: string
  try {
    resolvedDirectory = await realpath(directory)
  } catch (error: unknown) {
    if (isNotFound(error)) return { ok: true, missing: true }
    throw error
  }

  const relation = relative(root, resolvedDirectory)
  if (relation.length === 0 || relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation)) {
    return { ok: false, reason: 'unsafe persistence path' }
  }
  const segments = relation.split(sep)
  const sessionDirectory = segments[1]
  if (segments.length !== 2 || sessionDirectory === undefined || !sessionDirectory.startsWith('session-')) {
    return { ok: false, reason: 'unsafe persistence path' }
  }

  try {
    const info = await stat(file)
    if (!info.isFile()) return { ok: false, reason: 'session artifact is not a file' }
  } catch (error: unknown) {
    if (isNotFound(error)) {
      // The directory still exists and is safe to remove; only the log file is gone.
      return { ok: true, missing: false, directory: resolvedDirectory }
    }
    throw error
  }

  return { ok: true, missing: false, directory: resolvedDirectory }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && 'code' in error && error.code === 'ENOENT'
}
