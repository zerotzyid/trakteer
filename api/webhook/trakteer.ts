import type { ServerResponse } from 'node:http'
import {
  header,
  methodNotAllowed,
  readJsonBody,
  sendError,
  sendJson,
  type ApiRequest,
} from '../../src/http.ts'
import { isConfigError, orderSecret, readEnv } from '../../src/env.ts'
import { parseOrderCode, safeEqual } from '../../src/code.ts'
import { deliver, type TipEvent } from '../../src/notify.ts'

// Trakteer mengirim ulang event yang gagal (maksimal 3x) dan mematikan
// webhook kalau 3 event berturut-turut gagal. Dedupe di memori ini hanya
// jaring pengaman per-instance karena belum ada database.
const processed = new Map<string, number>()
const PROCESSED_LIMIT = 500

function alreadyProcessed(transactionId: string | null): boolean {
  if (!transactionId) return false
  const seen = processed.get(transactionId)
  const now = Date.now()
  for (const [key, at] of processed) {
    if (now - at > 24 * 60 * 60 * 1000) processed.delete(key)
  }
  if (seen && now - seen < 24 * 60 * 60 * 1000) return true
  if (processed.size >= PROCESSED_LIMIT) {
    const oldest = processed.keys().next()
    if (!oldest.done) processed.delete(oldest.value)
  }
  processed.set(transactionId, now)
  return false
}

function text(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (typeof value === 'number') return String(value)
  return null
}

function number(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export default async function handler(req: ApiRequest, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') {
    methodNotAllowed(res, 'POST')
    return
  }

  const expected = readEnv('TRAKTEER_WEBHOOK_TOKEN')
  if (!expected) {
    sendError(
      res,
      503,
      'not_configured',
      'TRAKTEER_WEBHOOK_TOKEN belum diset, jadi webhook tidak bisa diverifikasi.',
    )
    return
  }
  const given = header(req, 'x-webhook-token') ?? ''
  if (!given || !safeEqual(given, expected)) {
    sendError(res, 401, 'unauthorized', 'Header X-Webhook-Token tidak valid.')
    return
  }

  const parsed = await readJsonBody<Record<string, unknown>>(req)
  if (!parsed.ok) {
    sendError(
      res,
      parsed.reason === 'too_large' ? 413 : 400,
      parsed.reason,
      'Payload webhook harus JSON yang valid.',
    )
    return
  }

  let code: string | null = null
  try {
    code = parseOrderCode(orderSecret(), text(parsed.value.supporter_message) ?? '')
  } catch (error) {
    if (isConfigError(error)) {
      sendError(res, 503, 'not_configured', error.message)
      return
    }
    throw error
  }

  const event: TipEvent = {
    event: 'trakteer.tip',
    code,
    matched: code !== null,
    transactionId: text(parsed.value.transaction_id),
    supporterName: text(parsed.value.supporter_name),
    message: text(parsed.value.supporter_message),
    unit: text(parsed.value.unit),
    quantity: number(parsed.value.quantity),
    price: number(parsed.value.price),
    netAmount: number(parsed.value.net_amount),
    createdAt: text(parsed.value.created_at),
    receivedAt: new Date().toISOString(),
  }

  if (alreadyProcessed(event.transactionId)) {
    sendJson(res, 200, { ok: true, duplicate: true, matched: event.matched, code })
    return
  }

  // Selalu balas 200 cepat: kegagalan notifikasi tidak boleh membuat
  // Trakteer mematikan webhook sendiri.
  const delivery = await deliver(event)
  sendJson(res, 200, {
    ok: true,
    matched: event.matched,
    code,
    forwarded: delivery.forwarded,
    telegram: delivery.telegram,
    errors: delivery.errors,
  })
}
