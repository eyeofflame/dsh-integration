import type { IncomingMessage, ServerResponse } from 'node:http'

/** Largest accepted JSON request body for prompt changes. */
export const MAX_BODY_BYTES = 64 * 1024

/**
 * Read a bounded JSON object body.
 * @param req - incoming request carrying the body.
 * @returns the parsed object, or undefined when absent, oversized, or malformed.
 */
export async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return undefined
    }
    chunks.push(chunk)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? value as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Accept only requests whose Origin matches the Host.
 * @param req - incoming request.
 * @returns whether the request is same-origin (or has no Origin header).
 */
export function sameOrigin(req: IncomingMessage): boolean {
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

/**
 * Write a short plain-text response.
 * @param res - response to write.
 * @param status - HTTP status code.
 * @param body - response text.
 */
export function writeText(res: ServerResponse, status: number, body: string): void {
  if (res.writableEnded) return
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/**
 * Write a JSON response.
 * @param res - response to write.
 * @param status - HTTP status code.
 * @param value - JSON-serializable body.
 */
export function writeJson(res: ServerResponse, status: number, value: unknown): void {
  if (res.writableEnded) return
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/**
 * Render an error message for an unknown thrown value.
 * @param error - caught value.
 * @returns a readable message.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
