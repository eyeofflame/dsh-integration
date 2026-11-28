import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { afterEach, describe, expect, it } from 'vitest'

import * as BundledPowerShellSkill from '../src/bundled-skill/index.js'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('bundled PowerShell skill', () => {
  it('registers and loads the packaged PowerShell skill', async () => {
    context = new Context()
    await mountAgentLoopTestDependencies(context, { workingDirectory: true })
    await context.plugin(SkillRegistry)
    await context.plugin(BundledPowerShellSkill)

    const cwd = process.cwd()
    const summaries = await context.skills.list({ cwd })
    const summary = summaries.find(skill => skill.name === 'powershell-usage')
    const definition = await context.skills.get('powershell-usage', { cwd })

    expect(summary?.source).toBe('bundled')
    expect(summary?.whenToUse).toContain('准备运行 pwsh/PowerShell')
    expect(definition?.metadata?.['always-load']).toBe(true)
    expect(definition?.content).toContain('$PSVersionTable.PSVersion')
  })
})
