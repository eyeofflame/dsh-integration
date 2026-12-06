import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { readPendingRoots, writePendingRoots } from '../src/archive-cleaner/pending.js'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function manifestPath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-pending-'))
  roots.push(root)
  return join(root, 'plugins', 'dsh-efm-integration', 'pending-deletions.json')
}

describe('pending deletion manifest', () => {
  it('treats a missing file as an empty queue', async () => {
    await expect(readPendingRoots(await manifestPath())).resolves.toEqual({ roots: [] })
  })

  it('round-trips and deduplicates queued roots', async () => {
    const file = await manifestPath()
    await writePendingRoots(file, ['one', 'two', 'one'])

    const stored = JSON.parse(await readFile(file, 'utf8')) as { roots: string[] }
    expect(stored.roots).toEqual(['one', 'two'])
    await expect(readPendingRoots(file)).resolves.toEqual({ roots: ['one', 'two'] })
  })

  it('removes the file when the queue is empty', async () => {
    const file = await manifestPath()
    await writePendingRoots(file, ['one'])
    await writePendingRoots(file, [])

    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readPendingRoots(file)).resolves.toEqual({ roots: [] })
  })

  it('reports malformed manifests instead of acting on them', async () => {
    const file = await manifestPath()
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '{not json')
    await expect(readPendingRoots(file)).resolves.toMatchObject({
      roots: [],
      error: expect.stringContaining('invalid JSON'),
    })

    await writeFile(file, JSON.stringify({ version: 2, roots: ['one'] }))
    await expect(readPendingRoots(file)).resolves.toMatchObject({
      roots: [],
      error: expect.stringContaining('unsupported'),
    })

    await writeFile(file, JSON.stringify({ version: 1, roots: [1] }))
    await expect(readPendingRoots(file)).resolves.toMatchObject({
      roots: [],
      error: expect.stringContaining('non-empty string'),
    })
  })
})
