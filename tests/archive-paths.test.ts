import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { validateSessionLocation } from '../src/archive-cleaner/paths.js'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture(): Promise<{
  root: string
  project: string
  sessionDirectory: string
  log: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-paths-'))
  roots.push(root)
  const project = join(root, '--project--')
  const sessionDirectory = join(project, 'session-one')
  await mkdir(sessionDirectory, { recursive: true })
  const log = join(sessionDirectory, 'session.v4.jsonl')
  await writeFile(log, '{}\n')
  return { root, project, sessionDirectory, log }
}

describe('session artifact validation', () => {
  it('accepts a JSONL Session directory matching the Session id', async () => {
    const { root, sessionDirectory, log } = await fixture()

    const result = await validateSessionLocation(root, 'session-one', { kind: 'jsonl', path: log })

    expect(result).toEqual({ ok: true, missing: false, directory: sessionDirectory })
  })

  it('accepts ids that do not start with session-', async () => {
    const { root, project } = await fixture()
    const directory = join(project, 'social-b2ca54298b')
    await mkdir(directory)
    const log = join(directory, 'session.v4.jsonl')
    await writeFile(log, '{}\n')

    const result = await validateSessionLocation(root, 'social-b2ca54298b', { kind: 'jsonl', path: log })

    expect(result).toEqual({ ok: true, missing: false, directory })
  })

  it('returns an existing directory even when only the log file is gone', async () => {
    const { root, sessionDirectory, log } = await fixture()
    await rm(log)

    const result = await validateSessionLocation(root, 'session-one', { kind: 'jsonl', path: log })

    expect(result).toEqual({ ok: true, missing: false, directory: sessionDirectory })
  })

  it('treats a missing artifact directory as already deleted', async () => {
    const { root, log } = await fixture()
    await rm(join(root, '--project--', 'session-one'), { recursive: true, force: true })

    const result = await validateSessionLocation(root, 'session-one', { kind: 'jsonl', path: log })

    expect(result).toEqual({ ok: true, missing: true })
  })

  it('refuses a directory outside the sessions root', async () => {
    const { root } = await fixture()
    const outside = await mkdtemp(join(tmpdir(), 'dsh-archive-paths-outside-'))
    roots.push(outside)
    const directory = join(outside, 'session-outside')
    await mkdir(directory)
    const log = join(directory, 'session.v4.jsonl')
    await writeFile(log, '{}\n')

    const result = await validateSessionLocation(root, 'session-outside', { kind: 'jsonl', path: log })

    expect(result).toEqual({ ok: false, reason: 'unsafe persistence path' })
  })

  it('refuses nested project directories and a mismatched directory name', async () => {
    const { root, project } = await fixture()
    const nested = join(project, 'nested', 'session-deep')
    await mkdir(nested, { recursive: true })
    const nestedLog = join(nested, 'session.v4.jsonl')
    await writeFile(nestedLog, '{}\n')
    const ordinary = join(project, 'ordinary')
    await mkdir(ordinary)
    const ordinaryLog = join(ordinary, 'session.v4.jsonl')
    await writeFile(ordinaryLog, '{}\n')

    await expect(validateSessionLocation(root, 'session-deep', { kind: 'jsonl', path: nestedLog }))
      .resolves.toEqual({ ok: false, reason: 'unsafe persistence path' })
    await expect(validateSessionLocation(root, 'session-one', { kind: 'jsonl', path: ordinaryLog }))
      .resolves.toEqual({ ok: false, reason: 'unsafe persistence path' })
  })

  it('refuses non-JSONL locations and a missing root', async () => {
    const { root, log } = await fixture()

    await expect(validateSessionLocation(root, 'session-one', { kind: 'sqlite', path: log }))
      .resolves.toEqual({ ok: false, reason: 'unsupported sqlite persistence' })
    await expect(validateSessionLocation(join(root, 'absent'), 'session-one', { kind: 'jsonl', path: log }))
      .resolves.toEqual({ ok: false, reason: 'sessions root does not exist' })
  })
})
