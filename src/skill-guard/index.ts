import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { isModelInvocable, isSkillName } from '@deepseek-ai/dsh-skill'
import type { PostToolDecision, PreToolDecision, ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'

export const name = 'dsh-efm-integration-skill-guard'
export const inject = ['agents', 'skills', 'workingDirectory']

export interface Config {
  /** Tool name to exact Skill names that must be present before the tool may run. */
  requiredSkillsByTool?: Record<string, string[]>
}

interface GuardState {
  readonly loaded: Set<string>
  scannedSeq: number
}

export function apply(ctx: Context, config: Config = {}): void {
  const requirements = validateRequirements(config.requiredSkillsByTool ?? {})
  const states = new WeakMap<Agent, GuardState>()

  const stateFor = (agent: Agent): GuardState => {
    let state = states.get(agent)
    if (state === undefined) {
      state = { loaded: new Set(), scannedSeq: 0 }
      states.set(agent, state)
    }
    scanSessionHistory(agent, state)
    return state
  }

  ctx.on('tools/post-execute', async (
    exec: ToolExecution,
    result: Readonly<ToolExecutionResult>,
    next: () => Promise<PostToolDecision>,
  ): Promise<PostToolDecision> => {
    const decision = await next()
    if (exec.agent === undefined || exec.name !== 'skill' || result.isError || decision.kind === 'block') {
      return decision
    }
    const skillName = skillNameFrom(exec.arguments)
    if (skillName !== undefined) stateFor(exec.agent).loaded.add(skillName)
    return decision
  })

  ctx.on('tools/pre-execute', async (
    exec: ToolExecution,
    next: () => Promise<PreToolDecision>,
  ): Promise<PreToolDecision> => {
    const downstream = await next()
    if (downstream.kind !== 'allow' || exec.agent === undefined) return downstream
    const required = requirements.get(exec.name)
    if (required === undefined || required.length === 0) return downstream

    const state = stateFor(exec.agent)
    const missing = required.filter(skillName => !state.loaded.has(skillName))
    if (missing.length === 0) return downstream

    const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    const unavailable: string[] = []
    for (const skillName of missing) {
      const skill = await ctx.skills.get(skillName, {
        cwd,
        signal: exec.signal,
        scope: exec.agent,
      })
      exec.signal.throwIfAborted()
      if (skill === undefined || !isModelInvocable(skill)) unavailable.push(skillName)
    }

    if (unavailable.length > 0) {
      return {
        kind: 'deny',
        reason: `Tool ${exec.name} requires unavailable Skill${unavailable.length === 1 ? '' : 's'}: ${unavailable.join(', ')}. Install or enable the required Skill before retrying.`,
        info: { name: 'dsh-efm-integration-skill-guard', code: 'REQUIRED_SKILL_UNAVAILABLE' },
      }
    }

    return {
      kind: 'deny',
      reason: [
        `Tool ${exec.name} requires Skill${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}.`,
        `Call the skill tool with the exact Skill name${missing.length === 1 ? '' : 's'}, follow the loaded instructions, then retry ${exec.name}.`,
      ].join(' '),
      info: { name: 'dsh-efm-integration-skill-guard', code: 'REQUIRED_SKILL_NOT_LOADED' },
    }
  })
}

function validateRequirements(input: Record<string, string[]>): Map<string, string[]> {
  const requirements = new Map<string, string[]>()
  for (const [toolName, skillNames] of Object.entries(input)) {
    if (toolName.trim().length === 0) throw new Error('requiredSkillsByTool contains an empty tool name')
    if (!Array.isArray(skillNames) || skillNames.length === 0) {
      throw new Error(`requiredSkillsByTool.${toolName} must contain at least one Skill name`)
    }
    const unique = [...new Set(skillNames)]
    for (const skillName of unique) {
      if (!isSkillName(skillName)) {
        throw new Error(`requiredSkillsByTool.${toolName} contains invalid Skill name "${skillName}"`)
      }
    }
    requirements.set(toolName, unique)
  }
  return requirements
}

function scanSessionHistory(agent: Agent, state: GuardState): void {
  const events = agent.session.snapshotEvents()
  for (const event of events) {
    if (event.seq < state.scannedSeq) continue
    if (event.type === 'user/message') {
      const source = event.data.source as {
        kind?: unknown
        name?: unknown
        names?: unknown
      }
      if (source.kind === 'skill-invocation' && typeof source.name === 'string') {
        state.loaded.add(source.name)
      }
      if (source.kind === 'dsh-efm-integration-resident-skill' && Array.isArray(source.names)) {
        for (const skillName of source.names) {
          if (typeof skillName === 'string') state.loaded.add(skillName)
        }
      }
      continue
    }
    if (event.type !== 'tool/result' || event.data.message.isError) continue
    for (const block of event.data.message.content) {
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(/<skill_content name="([^"]+)">/g)) {
        const skillName = match[1]
        if (skillName !== undefined) state.loaded.add(skillName)
      }
    }
  }
  state.scannedSeq = agent.session.seq
}

function skillNameFrom(argumentsValue: unknown): string | undefined {
  if (typeof argumentsValue !== 'object' || argumentsValue === null || Array.isArray(argumentsValue)) {
    return undefined
  }
  const skillName = (argumentsValue as { name?: unknown }).name
  return typeof skillName === 'string' ? skillName : undefined
}
