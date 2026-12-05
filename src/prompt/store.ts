import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { dshHomePath } from '@deepseek-ai/dsh-home-paths'

/** Largest accepted replacement prompt, measured in UTF-8 bytes. */
export const MAX_PROMPT_BYTES = 128 * 1024

/** Persisted replacement prompt and the time it was saved. */
export interface StoredPrompt {
  readonly text: string
  readonly updatedAt: string
}

const VERSION = 1

function storePath(): string {
  return dshHomePath('plugins', 'dsh-efm-integration', 'system-prompt.json')
}

/**
 * Read the saved replacement prompt. A missing file is the unset state; an
 * unreadable or malformed file is reported so the caller can warn and fall back
 * to the default contract.
 * @returns the saved prompt, or undefined when none is saved.
 */
export async function readStored(): Promise<StoredPrompt | undefined> {
  let raw: string
  try {
    raw = await readFile(storePath(), 'utf8')
  } catch (error: unknown) {
    if (isNotFound(error)) return undefined
    throw error
  }
  const value: unknown = JSON.parse(raw)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('saved system prompt is not an object')
  }
  const record = value as Record<string, unknown>
  if (record['version'] !== VERSION) {
    throw new Error(`saved system prompt has unsupported version ${String(record['version'])}`)
  }
  const text = record['text']
  const updatedAt = record['updatedAt']
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new Error('saved system prompt has no text')
  }
  if (typeof updatedAt !== 'string' || updatedAt.trim().length === 0) {
    throw new Error('saved system prompt has no updatedAt')
  }
  return { text: text.replace(/^\uFEFF/, ''), updatedAt }
}

/**
 * Validate text supplied by the sidebar before it becomes a replacement.
 * @param value - untrusted JSON value from the management route.
 * @returns the normalized prompt text.
 */
export function validatePromptText(value: unknown): string {
  if (typeof value !== 'string') throw new Error('text must be a string')
  const text = value.replace(/^\uFEFF/, '')
  if (text.trim().length === 0) throw new Error('text must not be empty')
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > MAX_PROMPT_BYTES) {
    throw new Error(`text must be at most ${MAX_PROMPT_BYTES} UTF-8 bytes (received ${bytes})`)
  }
  return text
}

/**
 * Atomically replace the saved prompt.
 * @param text - validated replacement text.
 */
export async function writeStored(text: string): Promise<void> {
  const file = storePath()
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  const stored: StoredPrompt = { text, updatedAt: new Date().toISOString() }
  try {
    await writeFile(temporary, JSON.stringify({ version: VERSION, ...stored }), {
      encoding: 'utf8',
      flag: 'wx',
    })
    await rename(temporary, file)
  } catch (error: unknown) {
    // Keep the original write failure; the temporary file is best-effort cleanup.
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

/** Remove the saved prompt, restoring the bundled contract. */
export async function clearStored(): Promise<void> {
  await rm(storePath(), { force: true })
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && 'code' in error && error.code === 'ENOENT'
}
