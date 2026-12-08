import type { IncomingMessage, ServerResponse } from 'node:http'

export const MAX_BODY_BYTES = 64 * 1024

export type ApiRequest = IncomingMessage & { body?: unknown }

export function sendJson(
  res: ServerResponse,
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
  res.end(JSON.stringify(data))
}

export function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  sendJson(res, status, { error: { code, message } })
}

export function methodNotAllowed(res: ServerResponse, allow: string): void {
  sendJson(
    res,
    405,
    { error: { code: 'method_not_allowed', message: `Gunakan ${allow}.` } },
    { Allow: allow },
  )
}

export type BodyResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: 'invalid_json' | 'too_large' }

export async function readJsonBody<T>(req: ApiRequest): Promise<BodyResult<T>> {
  if (req.body && typeof req.body === 'object') return { ok: true, value: req.body as T }

  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > MAX_BODY_BYTES) return { ok: false, reason: 'too_large' }
    chunks.push(buffer)
  }
  if (size === 0) return { ok: false, reason: 'invalid_json' }

  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) as T }
  } catch {
    return { ok: false, reason: 'invalid_json' }
  }
}

export function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name]
  if (Array.isArray(value)) return value[0]
  return value
}
