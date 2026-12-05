import { createHash } from 'node:crypto'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { pureModeAppliesTo } from '../prompt/pure-mode.js'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-working-directory'
import {
  isModelInvocable,
  isSkillName,
  renderSkillContent,
  type SkillDefinition,
  type SkillSummary,
} from '@deepseek-ai/dsh-skill'
import { SessionSeq, type UserMessage } from '@deepseek-ai/dsh-session'

export const name = 'dsh-efm-integration-skill-router'
export const inject = ['agents', 'skills', 'workingDirectory']

export interface Config {
  /** Additional always-load Skill names, independent of frontmatter metadata. */
  residentSkills?: string[]
  /** Maximum characters of whenToUse copied into the routing supplement. */
  maxTriggerChars?: number
}

const DEFAULT_MAX_TRIGGER_CHARS = 500

interface RouterSource {
  readonly kind: 'dsh-efm-integration-skill-router'
  readonly form: 'instructions'
  readonly digest: string
}

interface ResidentSource {
  readonly kind: 'dsh-efm-integration-resident-skill'
  readonly form: 'instructions'
  readonly digest: string
  readonly names: readonly string[]
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-efm-integration-skill-router': RouterSource & ContextFormed
    'dsh-efm-integration-resident-skill': ResidentSource & ContextFormed
  }
}

export function apply(ctx: Context, config: Config = {}): void {
  const residentSkills = new Set(config.residentSkills ?? [])
  for (const skillName of residentSkills) {
    if (!isSkillName(skillName)) throw new Error(`invalid resident skill name "${skillName}"`)
  }
  const maxTriggerChars = config.maxTriggerChars ?? DEFAULT_MAX_TRIGGER_CHARS
  if (!Number.isInteger(maxTriggerChars) || maxTriggerChars < 16) {
    throw new Error('maxTriggerChars must be an integer greater than or equal to 16')
  }

  ctx.on('agent/pre-step', async (
    { agent, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || pureModeAppliesTo(ctx, agent)) return decision

    const cwd = await ctx.workingDirectory.ensure(agent, signal)
    const snapshot = await ctx.skills.snapshot({ cwd, signal, scope: agent })
    const skills = snapshot.skills.filter(isModelInvocable)
    if (skills.length === 0) return decision

    const messages: UserMessage[] = []
    const routing = buildRoutingMessage(skills, maxTriggerChars)
    if (routing !== undefined && !isVisibleDigest(
      agent,
      routing.source.kind,
      (routing.source as RouterSource).digest,
    )) {
      messages.push(routing)
    }

    const residents = await loadResidentSkills(ctx, agent, cwd, signal, skills, residentSkills)
    if (residents.length > 0) {
      const residentMessage = buildResidentMessage(residents)
      if (!isVisibleDigest(
        agent,
        residentMessage.source.kind,
        (residentMessage.source as ResidentSource).digest,
      )) {
        messages.push(residentMessage)
      }
    }

    if (messages.length === 0) return decision
    return { ...decision, messages: [...decision.messages, ...messages] }
  })
}

function buildRoutingMessage(skills: readonly SkillSummary[], maxTriggerChars: number): UserMessage | undefined {
  const entries = skills
    .map(skill => ({
      name: skill.name,
      trigger: normalize(skill.whenToUse ?? '', maxTriggerChars),
    }))
    .filter(entry => entry.trigger.length > 0)
  if (entries.length === 0) return undefined

  const digest = digestValue(entries)
  const source: RouterSource = {
    kind: 'dsh-efm-integration-skill-router',
    form: 'instructions',
    digest,
  }
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<dsh_efm_integration_skill_router>',
        'This routing supplement replaces earlier integration routing supplements in this session.',
        'The native available-skills catalog remains authoritative for names and descriptions.',
        '',
        ...entries.map(entry => `- \`${entry.name}\`: ${entry.trigger}`),
        '',
        'Before acting on a task that clearly matches one of these triggers, call the `skill` tool with the exact name and follow the loaded instructions.',
        '</dsh_efm_integration_skill_router>',
      ].join('\n'),
    }],
    source,
  })
}

async function loadResidentSkills(
  ctx: Context,
  agent: Agent,
  cwd: string,
  signal: AbortSignal,
  skills: readonly SkillSummary[],
  configuredNames: ReadonlySet<string>,
): Promise<SkillDefinition[]> {
  const residents: SkillDefinition[] = []
  for (const summary of skills) {
    const skill = await ctx.skills.get(summary.name, { cwd, signal, scope: agent })
    signal.throwIfAborted()
    if (skill === undefined || !isModelInvocable(skill)) continue
    if (configuredNames.has(skill.name) || isAlwaysLoad(skill)) residents.push(skill)
  }
  return residents
}

function isAlwaysLoad(skill: SkillDefinition): boolean {
  const metadata = skill.metadata
  if (metadata === undefined) return false
  return metadata['always-load'] === true || metadata.alwaysLoad === true
}

function buildResidentMessage(skills: readonly SkillDefinition[]): UserMessage {
  const names = skills.map(skill => skill.name).sort()
  const digest = digestValue(skills.map(skill => [skill.name, digestText(skill.content)]))
  const source: ResidentSource = {
    kind: 'dsh-efm-integration-resident-skill',
    form: 'instructions',
    digest,
    names,
  }
  return createUserMessage({
    content: [{
      type: 'text',
      text: [
        '<dsh_efm_integration_resident_skills>',
        'The following Skills are configured to stay active for this session. Apply their instructions throughout the task.',
        '',
        ...skills.map(skill => renderSkillContent(skill)),
        '</dsh_efm_integration_resident_skills>',
      ].join('\n'),
    }],
    source,
  })
}

function isVisibleDigest(agent: Agent, kind: string, digest: string): boolean {
  const visible = new Set(agent.session.surface.nodes)
  for (let index = agent.session.seq - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- DSH's own Skill catalog uses the same history API.
    const event = agent.session.eventAt(SessionSeq(index))
    if (event === undefined) break
    if (event.type !== 'user/message' || !visible.has(event.seq)) continue
    const source = event.data.source as { kind?: unknown; digest?: unknown }
    if (source.kind === kind && source.digest === digest) return true
  }
  return false
}

function normalize(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength
    ? normalized
    : `${normalized.slice(0, maxLength - 3)}...`
}

function digestValue(value: unknown): string {
  return digestText(JSON.stringify(value))
}

function digestText(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}
