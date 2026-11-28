import type { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it } from 'vitest'

import * as BundledPowerShellSkill from '../src/bundled-skill/index.js'
import * as IntegrationSkillGuard from '../src/skill-guard/index.js'
import * as IntegrationSkillRouter from '../src/skill-router/index.js'
import { createAgentHarness, requestText } from './support/harness.js'
import { MockAdapter, textResponse, toolCallResponse } from './support/mock-adapter.js'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('integration skill guard', () => {
  it('blocks pwsh until the required skill has been loaded', async () => {
    let pwshCalls = 0
    const adapter = new MockAdapter([
      toolCallResponse('p1', 'pwsh', { command: '$PSVersionTable.PSVersion' }),
      toolCallResponse('s1', 'skill', { name: 'powershell-usage' }),
      toolCallResponse('p2', 'pwsh', { command: '$PSVersionTable.PSVersion' }),
      textResponse('done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(SkillRegistry)
    harness.ctx.skills.register({
      name: 'powershell-usage',
      description: 'Use before running PowerShell commands.',
      source: 'test',
      content: 'Check the PowerShell version first.',
    })
    await harness.ctx.plugin(IntegrationSkillGuard, {
      requiredSkillsByTool: {
        pwsh: ['powershell-usage'],
      },
    })
    harness.ctx.tools.register(defineContentToolFixture({
      name: 'pwsh',
      description: 'Run a PowerShell command.',
      parameters: {
        command: { type: 'string', required: true, description: 'Command' },
      },
      async execute() {
        pwshCalls += 1
        return [{ type: 'text', text: 'powershell result' }]
      },
    }))
    harness.ctx.tools.register(defineContentToolFixture({
      name: 'skill',
      description: 'Load a skill.',
      parameters: {
        name: { type: 'string', required: true, description: 'Skill name' },
      },
      async execute() {
        return [{ type: 'text', text: 'skill loaded' }]
      },
    }))

    const agent = await harness.createAgent()
    await harness.runPrompt(agent, 'inspect the project')

    expect(pwshCalls).toBe(1)
    expect(adapter.requests).toHaveLength(4)
    expect(requestText(adapter, 1)).toContain('Tool pwsh requires Skill')
    expect(requestText(adapter, 1)).toContain('powershell-usage')
  })

  it('allows pwsh when the bundled resident skill has already been injected', async () => {
    let pwshCalls = 0
    const adapter = new MockAdapter([
      toolCallResponse('p1', 'pwsh', { command: '$PSVersionTable.PSVersion' }),
      textResponse('done'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(SkillRegistry)
    await harness.ctx.plugin(BundledPowerShellSkill)
    await harness.ctx.plugin(IntegrationSkillRouter)
    await harness.ctx.plugin(IntegrationSkillGuard, {
      requiredSkillsByTool: {
        pwsh: ['powershell-usage'],
      },
    })
    harness.ctx.tools.register(defineContentToolFixture({
      name: 'pwsh',
      description: 'Run a PowerShell command.',
      parameters: {
        command: { type: 'string', required: true, description: 'Command' },
      },
      async execute() {
        pwshCalls += 1
        return [{ type: 'text', text: 'powershell result' }]
      },
    }))

    const agent = await harness.createAgent()
    await harness.runPrompt(agent, 'inspect the project')

    expect(pwshCalls).toBe(1)
    expect(adapter.requests).toHaveLength(2)
    expect(requestText(adapter, 0)).toContain('<dsh_efm_integration_resident_skills>')
  })
})
