import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import * as IntegrationPrompt from '../src/prompt/index.js'
import type { PureMode } from '../src/prompt/pure-mode.js'
import { writeStored } from '../src/prompt/store.js'

function pureMode(ctx: Context): PureMode {
  const state = ctx.get('dshEfmPureMode', false) as PureMode | undefined
  if (state === undefined) throw new Error('pure mode service is not mounted')
  return state
}

let context: Context | undefined
let previousHome: string | undefined
const tempDirs: string[] = []

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'dsh-prompt-home-'))
  tempDirs.push(home)
  process.env.DSH_HOME = home
})

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function mount(config?: IntegrationPrompt.Config): Promise<Context> {
  context = new Context()
  context.provide('webServer', { register: () => () => {} })
  context.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) })
  await context.plugin(SessionProjectionRegistry)
  await context.plugin(SystemPrompt, { includeHarnessIdentity: true })
  await context.plugin(IntegrationPrompt, config)
  return context
}

describe('integration prompt', () => {
  it('adds coding, skill, MCP, and verification discipline to the assembled prompt', async () => {
    const ctx = await mount()

    const text = renderPrompt(await ctx.systemPrompt.assemble())

    expect(text).toContain('Act first')
    expect(text).toContain('Stop when evidence is sufficient')
    expect(text).toContain('Inspect the repository before making assumptions')
    expect(text).toContain('When a skill trigger matches, load and follow that skill')
    expect(text).toContain('Prefer the narrowest MCP tool surface')
    expect(text).toContain('Do not claim work is complete without verification evidence')
    expect(text).toContain('powered by DeepSeek Harness')
  })

  it('replaces every other section when a complete prompt is configured', async () => {
    const ctx = await mount({ prompt: 'You are a meticulous reviewer. Answer in French only.' })
    ctx.systemPrompt.section({ name: 'test:other', order: 10, text: 'OTHER SECTION TEXT' })

    const text = renderPrompt(await ctx.systemPrompt.assemble())

    expect(text).toBe('You are a meticulous reviewer. Answer in French only.')
    expect(text).not.toContain('OTHER SECTION TEXT')
    expect(text).not.toContain('Act first')
    expect(text).not.toContain('powered by DeepSeek Harness')
  })

  it('keeps double braces literal in a replacement', async () => {
    const ctx = await mount({ prompt: 'Explain the {{placeholder}} syntax to the user.' })

    const text = renderPrompt(await ctx.systemPrompt.assemble())

    expect(text).toBe('Explain the {{placeholder}} syntax to the user.')
  })

  it('loads a complete prompt from a file and strips a byte-order mark', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-prompt-'))
    tempDirs.push(directory)
    const file = join(directory, 'system.md')
    await writeFile(file, '\uFEFF# Custom prompt\n\nFollow the house style.\n', 'utf8')

    const ctx = await mount({ promptFile: file })

    const text = renderPrompt(await ctx.systemPrompt.assemble())
    expect(text.startsWith('# Custom prompt')).toBe(true)
    expect(text).toContain('Follow the house style.')
    expect(text).not.toContain('Act first')
  })

  it('uses a saved prompt at load time and drops every other section', async () => {
    await writeStored('Only this sentence reaches the model.')
    const ctx = await mount()
    ctx.systemPrompt.context({ name: 'test:runtime', order: 100, text: 'RUNTIME SNAPSHOT' })

    expect(pureMode(ctx).enabled).toBe(true)
    ctx.systemPrompt.section({ name: 'test:other', order: 10, text: 'OTHER SECTION TEXT' })
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toBe('Only this sentence reaches the model.')
    expect((await ctx.systemPrompt.assemble()).contexts).toHaveLength(0)
  })

  it('lets deployment configuration lock out the saved prompt', async () => {
    await writeStored('Sidebar text that must be ignored.')
    const ctx = await mount({ prompt: 'Configured text wins.' })

    expect(pureMode(ctx).enabled).toBe(false)
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toBe('Configured text wins.')
  })

  it('switches the rendered prompt and runtime context with the pure-mode state', async () => {
    const ctx = await mount()
    ctx.systemPrompt.context({ name: 'test:runtime', order: 100, text: 'RUNTIME SNAPSHOT' })
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain('Act first')

    pureMode(ctx).set(true, 'Chat only.')
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toBe('Chat only.')
    expect((await ctx.systemPrompt.assemble()).contexts).toHaveLength(0)

    pureMode(ctx).set(false)
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain('Act first')
    expect((await ctx.systemPrompt.assemble()).contexts.map(entry => entry.name)).toContain('test:runtime')
  })

  it('ignores an unreadable saved prompt and keeps the default contract', async () => {
    const home = process.env.DSH_HOME
    if (home === undefined) throw new Error('missing temporary home')
    const file = join(home, 'plugins', 'dsh-efm-integration', 'system-prompt.json')
    await mkdir(join(home, 'plugins', 'dsh-efm-integration'), { recursive: true })
    await writeFile(file, '{ not json', 'utf8')

    const ctx = await mount()
    expect(pureMode(ctx).enabled).toBe(false)
    expect(renderPrompt(await ctx.systemPrompt.assemble())).toContain('Act first')
  })

  it('rejects ambiguous, empty, and unreadable replacements at load time', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-prompt-'))
    tempDirs.push(directory)
    const empty = join(directory, 'empty.md')
    await writeFile(empty, '   \n', 'utf8')

    await expect(mount({ prompt: 'x', promptFile: 'y.md' })).rejects.toThrow('not both')
    await expect(mount({ prompt: '   ' })).rejects.toThrow('non-empty string')
    await expect(mount({ promptFile: join(directory, 'missing.md') })).rejects.toThrow('could not read promptFile')
    await expect(mount({ promptFile: empty })).rejects.toThrow('is empty')
  })
})
