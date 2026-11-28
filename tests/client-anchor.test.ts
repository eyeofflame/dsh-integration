import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'

interface PatchEntry {
  readonly id: string
  readonly name: string
}

describe('client module anchor', () => {
  it('mounts the bare package row required to load its browser half', async () => {
    const packageJson = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as {
      name: string
      exports: Record<string, unknown>
      dsh: { client?: unknown }
    }
    const patches = parse(
      await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'),
    ) as Array<{ insert: PatchEntry[] }>
    const entries = patches.flatMap(patch => patch.insert)

    expect(packageJson.dsh.client).toBeDefined()
    expect(packageJson.exports['.']).toEqual({
      types: './lib/index.d.ts',
      default: './lib/index.js',
    })
    expect(entries).toContainEqual({
      id: 'codex-parity-client-anchor',
      name: packageJson.name,
    })
  })
})
