/**
 * Durable message projection that replaces older assistant reasoning text with
 * a fixed placeholder in subsequent model requests. The assistant message,
 * its block order, its tool calls, and every tool result stay unchanged.
 * @module dsh-efm-integration/reasoning-budget/replay-projection
 */

import { freezeMessage } from '@deepseek-ai/dsh-llm'
import type { AssistantMessage, ContentBlock, Message } from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session/surface'

/** Text sent in place of omitted historical reasoning. */
export const REASONING_OMITTED = '[earlier reasoning omitted by dsh-efm-integration]'

/** How many recent assistant messages keep their original reasoning. */
export interface ReasoningReplayPolicy {
  /** Trailing assistant messages whose reasoning text is preserved. */
  keepRecent: number
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Replace older assistant reasoning text with a fixed placeholder in later requests.
     * Message identity, block order, tool calls, and tool results remain unchanged.
     * @messageProjection
     */
    'dsh-efm-integration/reasoning-replay': ReasoningReplayPolicy
  }
}

/**
 * Pure durable replay of one reasoning-replay decision. The latest
 * `keepRecent` assistant messages keep their full reasoning; every older
 * assistant message gets the placeholder and loses its provider replay
 * signature, so the adapter cannot send a signature that no longer matches
 * the text.
 */
export const reasoningReplayProjection: SessionMessageProjection<'dsh-efm-integration/reasoning-replay'> = {
  type: 'dsh-efm-integration/reasoning-replay',
  project(event, context) {
    const policy = readPolicy(event.data)
    const assistant: Array<{ seq: SessionSeq; message: AssistantMessage }> = []
    for (const seq of context.nodes) {
      const source = context.events[seq - context.baseSeq]
      const message = context.messages.get(seq)
        ?? (source?.type === 'assistant/message' ? source.data.message : undefined)
      if (message === undefined || message.role !== 'assistant') continue
      assistant.push({ seq, message })
    }

    const cutoff = assistant.length - policy.keepRecent
    const changed = new Map<SessionSeq, Message>()
    for (let index = 0; index < cutoff; index += 1) {
      const entry = assistant[index]
      if (entry === undefined) continue
      let omitted = false
      const content: ContentBlock[] = entry.message.content.map((block) => {
        if (block.type !== 'reasoning' || block.text === REASONING_OMITTED) return block
        omitted = true
        return { type: 'reasoning', text: REASONING_OMITTED }
      })
      if (!omitted) continue
      changed.set(entry.seq, freezeMessage({
        ...entry.message,
        content,
        source: {
          kind: 'model',
          provider: entry.message.source.provider,
          model: entry.message.source.model,
        },
      }))
    }
    return changed
  },
}

function readPolicy(value: unknown): ReasoningReplayPolicy {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('reasoning-replay: data must be an object')
  }
  const keepRecent = (value as Record<string, unknown>)['keepRecent']
  if (typeof keepRecent !== 'number' || !Number.isInteger(keepRecent) || keepRecent < 1 || keepRecent > 1_000) {
    throw new Error('reasoning-replay: keepRecent must be an integer between 1 and 1000')
  }
  return { keepRecent }
}
