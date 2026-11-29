import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'

import { clearArchivedSessions, inspectArchivedSessions } from './core.js'

export const name = 'dsh-efm-integration-archive-cleaner'
export const inject = [
  'webServer',
  'connection',
  'workspaceRegistry',
  'sessionController',
  'sessionPersistence',
  'sessions',
]

const ROUTE = '/plugins/dsh-efm-integration/archived-sessions'
const CONFIRM_HEADER = 'x-dsh-efm-integration-confirm'
const CONFIRM_VALUE = 'DELETE_ALL_ARCHIVED'

export function apply(ctx: Context): void {
  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const rejection = ctx.connection.requestRejection(req)
      if (rejection !== undefined) {
        writeText(res, rejection, rejection === 401 ? 'unauthorized' : 'forbidden')
        return
      }
      if (req.method === 'GET') {
        const currentPlan = await planArchivedSessions(ctx)
        writeJson(res, 200, {
          count: currentPlan.sessionIds.length,
          archivedCount: currentPlan.archivedSessionIds.length,
          blocked: currentPlan.blocked,
        })
        return
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        writeJson(res, 405, { error: 'method not allowed' })
        return
      }
      if (!sameOrigin(req)) {
        writeJson(res, 403, { error: 'cross-origin request refused' })
        return
      }
      if (req.headers[CONFIRM_HEADER] !== CONFIRM_VALUE) {
        writeJson(res, 400, { error: 'explicit delete confirmation required' })
        return
      }

      const result = await clearArchivedSessions(await dependencies(ctx))
      writeJson(res, result.blocked.length > 0 ? 409 : 200, result)
    } catch (error: unknown) {
      writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: ROUTE, handler }),
    'dsh-efm-integration: archived Session cleaner route',
  )
}

async function planArchivedSessions(ctx: Context) {
  return inspectArchivedSessions(await dependencies(ctx))
}

async function dependencies(ctx: Context) {
  const signal = AbortSignal.timeout(30_000)
  const list = await ctx.sessionController.list({}, signal)
  return {
    archivedSessionIds: ctx.workspaceRegistry.archivedSessionIds.map(String),
    summaries: list.items.map(item => ({
      sessionId: String(item.sessionId),
      ...item.parentSessionId === undefined ? {} : { parentSessionId: String(item.parentSessionId) },
      running: item.running,
      agentAvailable: item.agentAvailable,
    })),
    statSession: async (sessionId: string) => {
      const snapshot = await ctx.sessionPersistence.stat(sessionId as SessionId)
      return snapshot === undefined
        ? undefined
        : snapshot.location === undefined
          ? {}
          : { location: snapshot.location }
    },
    detachSession: async (sessionId: string) => {
      const id = sessionId as SessionId
      for (const workspace of ctx.workspaceRegistry.list()) {
        if (workspace.sessionIds.includes(id)) await workspace.detachSession(id)
      }
    },
    unarchiveSession: (sessionId: string) =>
      ctx.workspaceRegistry.unarchiveSession(sessionId as SessionId),
  }
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (origin === undefined) return true
  const host = req.headers.host
  if (host === undefined) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function writeText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function writeJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}
