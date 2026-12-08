import type { ServerResponse } from 'node:http'
import {
  header,
  methodNotAllowed,
  readJsonBody,
  sendError,
  sendJson,
  type ApiRequest,
} from '../src/http.ts'
import { isConfigError, orderSecret, readEnv } from '../src/env.ts'
import { createOrderCode, safeEqual } from '../src/code.ts'
import { createGiftPayment, TrakteerError } from '../src/trakteer.ts'

const MIN_AMOUNT = 1_000
const MAX_AMOUNT = 2_000_000
const MAX_QUANTITY = 100
const MAX_NAME = 30
const MAX_MESSAGE = 120
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

type Body = {
  amount?: unknown
  quantity?: unknown
  name?: unknown
  email?: unknown
  message?: unknown
}

export default async function handler(req: ApiRequest, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') {
    methodNotAllowed(res, 'POST')
    return
  }

  const apiKey = readEnv('BOT_API_KEY')
  if (apiKey) {
    const given = header(req, 'x-api-key') ?? ''
    if (!safeEqual(given, apiKey)) {
      sendError(res, 401, 'unauthorized', 'Header x-api-key tidak valid.')
      return
    }
  }

  const parsed = await readJsonBody<Body>(req)
  if (!parsed.ok) {
    sendError(
      res,
      parsed.reason === 'too_large' ? 413 : 400,
      parsed.reason,
      parsed.reason === 'too_large'
        ? 'Body permintaan melebihi 64 KB.'
        : 'Body harus JSON yang valid.',
    )
    return
  }

  const hasAmount = parsed.value.amount !== undefined && parsed.value.amount !== null && parsed.value.amount !== ''
  const hasQuantity =
    parsed.value.quantity !== undefined && parsed.value.quantity !== null && parsed.value.quantity !== ''
  const amount = hasAmount ? Number(parsed.value.amount) : null
  const quantity = hasQuantity ? Number(parsed.value.quantity) : null
  const name = typeof parsed.value.name === 'string' ? parsed.value.name.trim() : ''
  const email = typeof parsed.value.email === 'string' ? parsed.value.email.trim() : ''
  const note = typeof parsed.value.message === 'string' ? parsed.value.message.trim() : ''

  if (amount !== null && (!Number.isInteger(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT)) {
    sendError(
      res,
      400,
      'invalid_amount',
      `amount harus bilangan bulat ${MIN_AMOUNT}-${MAX_AMOUNT} rupiah.`,
    )
    return
  }
  if (amount === null && quantity === null) {
    sendError(res, 400, 'invalid_amount', 'Isi amount (nominal rupiah) atau quantity (jumlah unit).')
    return
  }
  if (amount === null && quantity !== null) {
    if (!Number.isFinite(quantity) || quantity < 0.01 || quantity > MAX_QUANTITY) {
      sendError(res, 400, 'invalid_quantity', `quantity harus 0.01-${MAX_QUANTITY}.`)
      return
    }
  }
  if (name.length < 1 || name.length > MAX_NAME) {
    sendError(res, 400, 'invalid_name', `name wajib diisi, maksimal ${MAX_NAME} karakter.`)
    return
  }
  if (!EMAIL_PATTERN.test(email) || email.length > 100) {
    sendError(res, 400, 'invalid_email', 'email tidak valid.')
    return
  }
  if (note.length > MAX_MESSAGE) {
    sendError(res, 400, 'invalid_message', `message maksimal ${MAX_MESSAGE} karakter.`)
    return
  }

  let code: string
  try {
    code = createOrderCode(orderSecret())
  } catch (error) {
    if (isConfigError(error)) {
      sendError(res, 503, 'not_configured', error.message)
      return
    }
    throw error
  }

  // Kode order ditulis otomatis ke kolom "Pesan" supaya webhook bisa
  // mencocokkan pembayaran tanpa database.
  const message = [`Order ${code}`, note].filter(Boolean).join(' · ').slice(0, 200)

  try {
    const payment = await createGiftPayment({
      amount: amount ?? undefined,
      quantity: amount === null && quantity !== null ? quantity : undefined,
      name,
      email,
      message,
    })
    sendJson(res, 201, {
      code,
      quantity: payment.quantity,
      gateway: payment.gateway,
      amount: payment.amount,
      total: payment.total,
      qris: payment.qris,
      qrImageUrl: payment.qrImageUrl,
      checkoutUrl: payment.checkoutUrl,
      expiresAt: payment.expiresAt,
      paymentRef: payment.orderId,
      trakteerPage: `https://trakteer.id/${readEnv('TRAKTEER_PAGE') ?? 'zerotzyid'}/gift`,
      instructions: `Scan QRIS, lalu tunggu notifikasi otomatis. Kode order ${code} dibayar hanya sekali.`,
    })
  } catch (error) {
    if (isConfigError(error)) {
      sendError(res, 503, 'not_configured', error.message)
      return
    }
    if (error instanceof TrakteerError) {
      sendError(res, 502, 'trakteer_error', error.message)
      return
    }
    sendError(res, 500, 'internal_error', 'Terjadi kesalahan di server.')
  }
}
