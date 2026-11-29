import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('reasoning-replay repair script', () => {
  it('marks legacy events ignorable without renumbering the log', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-repair-reasoning-'))
    roots.push(root)
    const file = join(root, 'session.v4.jsonl.zstd')
    const header = {
      type: 'session',
      version: 4,
      id: 'session-test',
      createdAt: 0,
      cwd: root,
      isSeeded: false,
      delegationDepth: 0,
      agentPreset: 'standard',
    }
    const first = { type: 'turn/start', seq: 0, time: 0, data: { turn: 1 } }
    const legacy = {
      type: 'dsh-efm-integration/reasoning-replay',
      seq: 1,
      time: 0,
      data: { keepRecent: 2 },
    }
    const last = { type: 'turn/end', seq: 2, time: 0, data: { turn: 1, reason: { kind: 'completed' } } }
    await writeFile(file, zstdCompressSync(Buffer.from([
      JSON.stringify(header),
      JSON.stringify(first),
      JSON.stringify(legacy),
      JSON.stringify(last),
      '',
    ].join('\n'))))

    execFileSync(process.execPath, ['scripts/repair-reasoning-replay.mjs', file], {
      cwd: process.cwd(),
      stdio: 'pipe',
    })

    const text = zstdDecompressSync(await readFile(file)).toString('utf8')
    const events = text.split('\n').filter(Boolean).slice(1).map(line => JSON.parse(line))
    expect(events.map(event => event.seq)).toEqual([0, 1, 2])
    expect(events[1]).toMatchObject({
      type: 'dsh-efm-integration/reasoning-replay',
      seq: 1,
      ignorable: true,
    })
  })
})
