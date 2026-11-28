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
      description: string
      exports: Record<string, unknown>
      dsh: { client?: unknown }
    }
    const patches = parse(
      await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8'),
    ) as Array<{ insert: PatchEntry[] }>
    const entries = patches.flatMap(patch => patch.insert)

    expect(packageJson.name).toBe('dsh-efm-integration')
    expect(packageJson.description).not.toMatch(/codex/i)
    expect(packageJson.dsh.client).toBeDefined()
    expect(packageJson.exports['.']).toEqual({
      types: './lib/index.d.ts',
      default: './lib/index.js',
    })
    expect(entries).toContainEqual({
      id: 'dsh-efm-integration-client-anchor',
      name: packageJson.name,
    })
    expect(entries.every(entry => entry.id.startsWith(`${packageJson.name}-`))).toBe(true)
    expect(entries.every(entry => (
      entry.name === packageJson.name || entry.name.startsWith(`${packageJson.name}/`)
    ))).toBe(true)
  })

  it('describes the product without the retired Codex branding', async () => {
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8')
    const agentInstructions = await readFile(new URL('../AGENTS.md', import.meta.url), 'utf8')

    expect(readme).not.toMatch(/codex/i)
    expect(agentInstructions).not.toMatch(/codex/i)
  })
})
