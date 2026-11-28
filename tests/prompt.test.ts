import { Context } from '@deepseek-ai/cordis'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { afterEach, describe, expect, it } from 'vitest'

import * as CodexParityPrompt from '../src/prompt/index.js'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('codex parity prompt', () => {
  it('adds coding, skill, MCP, and verification discipline to the assembled prompt', async () => {
    context = new Context()
    await context.plugin(SessionProjectionRegistry)
    await context.plugin(SystemPrompt, { includeHarnessIdentity: false })
    await context.plugin(CodexParityPrompt)

    const text = renderPrompt(await context.systemPrompt.assemble())

    expect(text).toContain('Inspect the repository before making assumptions')
    expect(text).toContain('When a skill trigger matches, load and follow that skill')
    expect(text).toContain('Prefer the narrowest MCP tool surface')
    expect(text).toContain('Do not claim work is complete without verification evidence')
  })
})
