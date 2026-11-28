import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import type { Context } from '@deepseek-ai/cordis'
import {
  BUNDLED_SKILL_RANK,
  type SkillCandidate,
  type SkillDefinition,
  type SkillProvider,
} from '@deepseek-ai/dsh-skill'
import { parse } from 'yaml'

export const name = 'dsh-efm-integration-bundled-skill'
export const inject = ['skills']

const PROVIDER_NAME = 'dsh-efm-integration'
const SKILL_PATH = fileURLToPath(new URL('../../skills/powershell-usage/SKILL.md', import.meta.url))
const RESOURCE_BASE = {
  kind: 'directory',
  path: fileURLToPath(new URL('../../skills/powershell-usage/', import.meta.url)),
} as const
const INVOCATION = { modelInvocable: true, userInvocable: true } as const

interface ParsedSkill {
  readonly candidate: SkillCandidate
  readonly content: string
}

async function readBundledSkill(): Promise<ParsedSkill> {
  const raw = await readFile(SKILL_PATH, 'utf8')
  const parsed = parseSkillDocument(raw)
  const candidate: SkillCandidate = {
    name: parsed.name,
    description: parsed.description,
    ...parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse },
    invocation: INVOCATION,
    provider: PROVIDER_NAME,
    source: 'bundled',
    resourceBase: RESOURCE_BASE,
    rank: BUNDLED_SKILL_RANK,
    locator: SKILL_PATH,
    path: SKILL_PATH,
    ...parsed.metadata === undefined ? {} : { metadata: parsed.metadata },
  }
  return { candidate, content: parsed.content }
}

const provider: SkillProvider = {
  name: PROVIDER_NAME,
  async list() {
    return [(await readBundledSkill()).candidate]
  },
  async get(_candidate): Promise<SkillDefinition | undefined> {
    const { candidate, content } = await readBundledSkill()
    return {
      name: candidate.name,
      description: candidate.description,
      ...candidate.whenToUse === undefined ? {} : { whenToUse: candidate.whenToUse },
      invocation: candidate.invocation,
      provider: candidate.provider,
      source: candidate.source,
      resourceBase: RESOURCE_BASE,
      path: SKILL_PATH,
      ...candidate.metadata === undefined ? {} : { metadata: candidate.metadata },
      content,
    }
  },
}

export function apply(ctx: Context): void {
  ctx.skills.registerProvider(() => provider)
}

function parseSkillDocument(raw: string): {
  name: string
  description: string
  whenToUse?: string
  metadata?: Readonly<Record<string, unknown>>
  content: string
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)
  if (match === null) throw new Error('bundled PowerShell skill is missing YAML frontmatter')
  const frontmatter = parse(match[1] ?? '') as unknown
  if (frontmatter === null || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
    throw new Error('bundled PowerShell skill frontmatter must be an object')
  }
  const record = frontmatter as Record<string, unknown>
  const skillName = record.name
  const description = record.description
  const whenToUse = record.whenToUse
  const metadata = record.metadata
  if (typeof skillName !== 'string' || typeof description !== 'string') {
    throw new Error('bundled PowerShell skill requires string name and description')
  }
  if (whenToUse !== undefined && typeof whenToUse !== 'string') {
    throw new Error('bundled PowerShell skill whenToUse must be a string')
  }
  if (metadata !== undefined && (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata))) {
    throw new Error('bundled PowerShell skill metadata must be an object')
  }
  return {
    name: skillName,
    description,
    ...whenToUse === undefined ? {} : { whenToUse },
    ...metadata === undefined ? {} : { metadata: metadata as Readonly<Record<string, unknown>> },
    content: raw.slice(match[0].length),
  }
}
