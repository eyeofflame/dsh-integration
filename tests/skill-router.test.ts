import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { afterEach, describe, expect, it } from 'vitest'

import * as IntegrationSkillRouter from '../src/skill-router/index.js'
import { createAgentHarness, requestText } from './support/harness.js'
import { MockAdapter, textResponse } from './support/mock-adapter.js'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('integration skill router', () => {
  it('publishes whenToUse routing hints before the model acts', async () => {
    const adapter = new MockAdapter([textResponse('done')])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(SkillRegistry)
    await harness.ctx.plugin(IntegrationSkillRouter)
    harness.ctx.skills.register({
      name: 'firefox-fix',
      description: 'Fix Firefox-only UI defects.',
      whenToUse: 'Use when Chromium works but Firefox is broken.',
      source: 'test',
      content: '# Firefox fix',
    })

    const agent = await harness.createAgent()
    await harness.runPrompt(agent, 'fix the Firefox shimmer')

    const text = requestText(adapter, 0)
    expect(text).toContain('<dsh_efm_integration_skill_router>')
    expect(text).toContain('Use when Chromium works but Firefox is broken.')
  })

  it('stops injecting skills while pure mode is enabled', async () => {
    const adapter = new MockAdapter([textResponse('done')])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    harness.ctx.provide('dshEfmPureMode', { enabled: true, text: 'Chat only.' })
    await harness.ctx.plugin(SkillRegistry)
    await harness.ctx.plugin(IntegrationSkillRouter)
    harness.ctx.skills.register({
      name: 'firefox-fix',
      description: 'Fix Firefox-only UI defects.',
      whenToUse: 'Use when Chromium works but Firefox is broken.',
      source: 'test',
      content: '# Firefox fix',
    })

    const agent = await harness.createAgent()
    await harness.runPrompt(agent, 'fix the Firefox shimmer')

    expect(requestText(adapter, 0)).not.toContain('<dsh_efm_integration_skill_router>')
    expect(requestText(adapter, 0)).not.toContain('# Firefox fix')
  })

  it('injects an always-load skill body once', async () => {
    const adapter = new MockAdapter([textResponse('done')])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(SkillRegistry)
    await harness.ctx.plugin(IntegrationSkillRouter)
    harness.ctx.skills.register({
      name: 'engineer-style',
      description: 'Persistent engineering style.',
      source: 'test',
      metadata: { 'always-load': true },
      content: 'Always inspect before editing.',
    })

    const agent = await harness.createAgent()
    await harness.runPrompt(agent, 'change the parser')

    const text = requestText(adapter, 0)
    expect(text).toContain('<dsh_efm_integration_resident_skills>')
    expect(text.match(/Always inspect before editing\./g)).toHaveLength(1)
  })

  it('does not duplicate an unchanged routing supplement on the next turn', async () => {
    const adapter = new MockAdapter([
      textResponse('first'),
      textResponse('second'),
    ])
    const harness = await createAgentHarness(adapter)
    context = harness.ctx
    await harness.ctx.plugin(SkillRegistry)
    await harness.ctx.plugin(IntegrationSkillRouter)
    harness.ctx.skills.register({
      name: 'firefox-fix',
      description: 'Fix Firefox-only UI defects.',
      whenToUse: 'Use when Chromium works but Firefox is broken.',
      source: 'test',
      content: '# Firefox fix',
    })

    const agent = await harness.createAgent()
    await harness.runPrompt(agent, 'first task')
    await harness.runPrompt(agent, 'second task')

    expect(requestText(adapter, 1).match(/Use when Chromium works but Firefox is broken\./g)).toHaveLength(1)
  })
})
