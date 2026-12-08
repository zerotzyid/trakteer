import axios from 'axios'
import { load } from 'cheerio'
import { ConfigError, readEnv, requireEnv } from './env.ts'

export type Gateway = 'xendit' | 'midtrans' | 'flip'

export type GiftInput = {
  /** Nominal rupiah dari kolom "Rp" di bawah "Kirim Dukungan". */
  amount?: number
  /** Alternatif: jumlah unit (boleh desimal, mis. 0.1). */
  quantity?: number
  name: string
  email: string
  message: string
}

export type GiftPayment = {
  gateway: Gateway
  quantity: number
  amount: number
  total: number
  qris: string | null
  qrImageUrl: string | null
  checkoutUrl: string | null
  expiresAt: string | null
  orderId: string | null
}

export class TrakteerError extends Error {
  status: number | null

  constructor(message: string, status: number | null = null) {
    super(message)
    this.name = 'TrakteerError'
    this.status = status
  }
}

export const PAYMENT_ENDPOINTS: Record<Gateway, string> = {
  xendit: '/v2/fe/pay/xendit/qris',
  midtrans: '/v2/fe/pay/midtrans/midtrans-qris',
  flip: '/v2/fe/pay/flip/flip-qris',
}

export const CHECKOUT_PATHS: Record<Gateway, string> = {
  xendit: '/checkout/xendit/qris',
  midtrans: '/checkout/midtrans/qris',
  flip: '/checkout/flip/qris',
}

const DEFAULT_UNIT_PRICE = 10_000
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

type Config = {
  page: string
  baseUrl: string
  apiBaseUrl: string
  cookie: string
  csrf: string | undefined
  gateway: Gateway
  times: string | undefined
}

function gateway(name: string | undefined): Gateway {
  return name === 'midtrans' || name === 'flip' ? name : 'xendit'
}

function config(): Config {
  const cookie = requireEnv('TRAKTEER_SESSION_COOKIE')
  return {
    page: readEnv('TRAKTEER_PAGE') ?? 'zerotzyid',
    baseUrl: (readEnv('TRAKTEER_BASE_URL') ?? 'https://trakteer.id').replace(/\/+$/, ''),
    apiBaseUrl: (readEnv('TRAKTEER_API_BASE_URL') ?? 'https://api.trakteer.id').replace(/\/+$/, ''),
    cookie,
    csrf: readEnv('TRAKTEER_CSRF_TOKEN'),
    gateway: gateway(readEnv('TRAKTEER_GATEWAY')),
    times: readEnv('TRAKTEER_TIMES'),
  }
}

export function mergeCookies(existing: string, setCookie: string[] | undefined): string {
  const jar = new Map<string, string>()
  for (const part of existing.split(';')) {
    const index = part.indexOf('=')
    if (index < 1) continue
    jar.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
  }
  for (const raw of setCookie ?? []) {
    const first = raw.split(';')[0]
    const index = first.indexOf('=')
    if (index < 1) continue
    jar.set(first.slice(0, index).trim(), first.slice(index + 1).trim())
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
}

function headers(cfg: Config, cookie: string, csrf?: string, inertiaVersion?: string): Record<string, string> {
  const base: Record<string, string> = {
    Cookie: cookie,
    Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
    'User-Agent': USER_AGENT,
    Referer: `${cfg.baseUrl}/${cfg.page}/gift`,
    Origin: cfg.baseUrl,
    'X-Requested-With': 'XMLHttpRequest',
  }
  if (csrf) base['X-CSRF-TOKEN'] = csrf
  if (inertiaVersion) {
    base['X-Inertia'] = 'true'
    base['X-Inertia-Version'] = inertiaVersion
  }
  return base
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function get(source: unknown, path: string[]): unknown {
  let current: unknown = source
  for (const key of path) {
    if (!isRecord(current)) return undefined
    current = current[key]
  }
  return current
}

function findRecord(
  source: unknown,
  predicate: (record: Record<string, unknown>) => boolean,
  depth = 0,
): Record<string, unknown> | null {
  if (depth > 10) return null
  if (Array.isArray(source)) {
    for (const entry of source) {
      const found = findRecord(entry, predicate, depth + 1)
      if (found) return found
    }
    return null
  }
  if (!isRecord(source)) return null
  if (predicate(source)) return source
  for (const value of Object.values(source)) {
    const found = findRecord(value, predicate, depth + 1)
    if (found) return found
  }
  return null
}

function firstValue(source: unknown, keys: string[], depth = 0): string | null {
  if (depth > 10) return null
  if (Array.isArray(source)) {
    for (const entry of source) {
      const found = firstValue(entry, keys, depth + 1)
      if (found !== null) return found
    }
    return null
  }
  if (!isRecord(source)) return null
  for (const [key, value] of Object.entries(source)) {
    if (keys.includes(key) && (typeof value === 'string' || typeof value === 'number')) {
      const text = String(value).trim()
      if (text !== '') return text
    }
  }
  for (const value of Object.values(source)) {
    const found = firstValue(value, keys, depth + 1)
    if (found !== null) return found
  }
  return null
}

function fromHtml(html: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    if (match?.[1]) return match[1]
  }
  return null
}

export type GiftPage = {
  csrf: string | undefined
  version: string | undefined
  creatorId: string | null
  creatorName: string | null
  unitId: string | null
  unitName: string | null
  unitPrice: number
  times: string[]
  feeBySupporter: boolean
}

/**
 * Struktur halaman gift (Inertia.js):
 * props.creator.data.{id, name, active_unit.data.{id, price}}
 * props.payload.isPaymentFeeBySupporter, data-page.version
 */
export function parseGiftPage(html: string, fallbackCsrf?: string): GiftPage {
  const $ = load(html)
  const csrf =
    $('meta[name="csrf-token"]').attr('content') ??
    $('input[name="_token"]').first().attr('value') ??
    fallbackCsrf

  let page: Record<string, unknown> | null = null
  const rawPage = $('[data-page]').first().attr('data-page')
  if (rawPage) {
    try {
      const parsed: unknown = JSON.parse(rawPage)
      page = isRecord(parsed) ? parsed : null
    } catch {
      page = null
    }
  }

  const creatorRecord =
    (get(page, ['props', 'creator', 'data']) as Record<string, unknown> | undefined) ??
    findRecord(page, (record) => 'page' in record && 'active_unit' in record) ??
    findRecord(page, (record) => 'username' in record) ??
    null
  const unitRecord =
    (get(creatorRecord, ['active_unit', 'data']) as Record<string, unknown> | undefined) ??
    findRecord(creatorRecord ?? page, (record) => 'price' in record && 'id' in record) ??
    findRecord(page, (record) => 'price' in record && 'name' in record) ??
    null

  const creatorId =
    firstValue(creatorRecord, ['id']) ??
    firstValue(page, ['creator_id', 'creatorId']) ??
    fromHtml(html, [/"creator_id"\s*:\s*"([^"]+)"/, /data-creator-id="([^"]+)"/])
  const unitId =
    firstValue(unitRecord, ['id']) ??
    firstValue(page, ['unit_id', 'unitId']) ??
    fromHtml(html, [/(?:"unit_id"|"unitId")\s*:\s*"([^"]+)"/, /data-unit-id="([^"]+)"/])
  const priceText =
    firstValue(unitRecord, ['price']) ??
    firstValue(creatorRecord, ['price']) ??
    fromHtml(html, [/"price"\s*:\s*"?(\d+(?:\.\d+)?)"?/])

  const timesRecord = findRecord(unitRecord ?? creatorRecord ?? page, (record) => Array.isArray(record.times))
  const times = ((timesRecord?.times as unknown[]) ?? [])
    .map((entry) => Number(entry))
    .filter((value) => Number.isFinite(value) && value >= 1)
    .map((value) => String(value))

  return {
    csrf,
    version: typeof page?.version === 'string' ? page.version : undefined,
    creatorId,
    creatorName: firstValue(creatorRecord, ['name']) ?? null,
    unitId,
    unitName: firstValue(unitRecord, ['name']) ?? null,
    unitPrice: Math.round(Number(priceText ?? 0)) || DEFAULT_UNIT_PRICE,
    times: times.length > 0 ? [...new Set(times)] : ['1'],
    feeBySupporter: get(page, ['props', 'payload', 'isPaymentFeeBySupporter']) === true,
  }
}

export type CheckoutInfo = {
  qris: string | null
  qrImageUrl: string | null
  checkoutUrl: string | null
  expiresAt: string | null
  orderId: string | null
}

export function extractCheckout(payload: unknown, location: string | null = null): CheckoutInfo {
  const qris = firstValue(payload, ['qr_string', 'qrString', 'qr_code', 'qrCode', 'qris'])
  const qrImageUrl = firstValue(payload, [
    'qr_image',
    'qrImage',
    'qr_url',
    'qrUrl',
    'qr_code_url',
    'qrCodeUrl',
  ])
  const checkoutUrl =
    firstValue(payload, [
      'checkout_url',
      'checkoutUrl',
      'invoice_url',
      'invoiceUrl',
      'payment_url',
      'paymentUrl',
      'redirect_url',
      'redirectUrl',
      'url',
      'redirect',
    ]) ?? location
  const expiresAt = firstValue(payload, ['expires_at', 'expiresAt', 'expiry_date', 'expired_at', 'expiryDate'])
  const orderId = firstValue(payload, [
    'order_id',
    'orderId',
    'transaction_id',
    'transactionId',
    'invoice_id',
    'invoiceId',
    'external_id',
  ])
  return {
    qris: qris ?? null,
    qrImageUrl: qrImageUrl ?? null,
    checkoutUrl: checkoutUrl ?? null,
    expiresAt: expiresAt ?? null,
    orderId: orderId ?? null,
  }
}

export function fromHtmlCheckout(html: string): CheckoutInfo {
  const $ = load(html)
  const image =
    $('img[src*="qr" i]').first().attr('src') ??
    $('[data-qr-image]').first().attr('data-qr-image') ??
    null
  const code = $('[data-qr-string]').first().attr('data-qr-string')
  const raw = code ?? $('code').filter((_, element) => $(element).text().trim().startsWith('000201')).first().text()
  return {
    qris: raw && raw.trim() !== '' ? raw.trim() : null,
    qrImageUrl: image ?? null,
    checkoutUrl: null,
    expiresAt: null,
    orderId: null,
  }
}

function errorMessage(payload: unknown): string | null {
  if (!isRecord(payload)) return null
  const direct = ['message', 'error', 'errors', 'detail']
  for (const key of direct) {
    const value = payload[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
    if (isRecord(value)) {
      const first = Object.values(value)[0]
      if (typeof first === 'string' && first.trim() !== '') return first.trim()
      if (Array.isArray(first) && typeof first[0] === 'string') return String(first[0])
    }
  }
  const nested = firstValue(payload, ['message', 'error_description'])
  return nested
}

type Session = { cfg: Config; cookie: string; page: GiftPage }

async function openGiftPage(cfg: Config): Promise<Session> {
  const url = `${cfg.baseUrl}/${cfg.page}/gift`
  try {
    const response = await axios.get<string>(url, {
      timeout: 9_000,
      headers: headers(cfg, cfg.cookie),
      transformResponse: (raw: unknown) => raw,
      responseType: 'text',
    })
    const setCookie = response.headers?.['set-cookie'] as unknown
    const cookie = mergeCookies(
      cfg.cookie,
      Array.isArray(setCookie) ? setCookie.map(String) : typeof setCookie === 'string' ? [setCookie] : [],
    )
    const html = String(response.data ?? '')
    const page = parseGiftPage(html, cfg.csrf)
    if (!page.creatorId || !page.unitId) {
      throw new TrakteerError(
        'Halaman gift tidak memuat creator/unit (props.creator.data). Cookie sesi mungkin kedaluwarsa.',
      )
    }
    return { cfg, cookie, page }
  } catch (error) {
    if (error instanceof TrakteerError) throw error
    throw toTrakteerError(error, 'Gagal membuka halaman gift Trakteer.')
  }
}

/** Total termasuk biaya, toleran terhadap perubahan endpoint. */
async function resolveTotal(session: Session, quantity: number, amount: number): Promise<number> {
  const { cfg, cookie, page } = session
  try {
    const response = await axios.post(
      `${cfg.apiBaseUrl}/v2/fe/payment/total`,
      {
        creator_id: page.creatorId,
        unit_id: page.unitId,
        quantity,
        times: page.times[0] ?? '1',
        payment_method: 'qris',
        is_payment_fee_by_supporter: page.feeBySupporter,
      },
      {
        timeout: 9_000,
        headers: headers(cfg, cookie, page.csrf, page.version),
        validateStatus: (status) => status < 500,
      },
    )
    const reported = Number(firstValue(response.data, ['total', 'grand_total', 'total_amount']) ?? 0)
    return Number.isFinite(reported) && reported > 0 ? reported : amount
  } catch {
    return amount
  }
}

async function fetchCheckoutPage(session: Session, url: string): Promise<CheckoutInfo> {
  const { cfg, cookie, page } = session
  const response = await axios.get<string>(url, {
    timeout: 9_000,
    headers: headers(cfg, cookie, page.csrf, page.version),
    transformResponse: (raw: unknown) => raw,
    responseType: 'text',
    validateStatus: (status) => status < 500,
  })
  const body = String(response.data ?? '')
  let payload: unknown = null
  if (body.trim().startsWith('{')) {
    try {
      payload = JSON.parse(body)
    } catch {
      payload = null
    }
  }
  return payload ? extractCheckout(payload) : fromHtmlCheckout(body)
}

/**
 * Membuat pembayaran: buka halaman gift dengan cookie sesi, ambil creator/unit/
 * CSRF/Inertia version, kirim form ke endpoint gateway QRIS, lalu ambil QR.
 */
export async function createGiftPayment(input: GiftInput): Promise<GiftPayment> {
  const cfg = config()
  const session = await openGiftPage(cfg)
  const { page } = session
  const times = cfg.times ?? page.times[0] ?? '1'

  // Halaman gift memakai kolom nominal "Rp" (mis. 1.000 untuk unit Rp 10.000),
  // jadi nominal adalah acuan dan quantity diturunkan dari harga unit.
  const amount = input.amount ?? Math.round((input.quantity ?? 1) * page.unitPrice)
  const quantity = roundQuantity(input.amount ? input.amount / page.unitPrice : (input.quantity ?? 1))
  const total = await resolveTotal(session, quantity, amount)

  const form = new URLSearchParams({
    _token: page.csrf ?? '',
    creator_id: page.creatorId ?? '',
    unit_id: page.unitId ?? '',
    quantity: String(quantity),
    amount: String(amount),
    times,
    guest_email: input.email,
    payment_method: 'qris',
    tos_accepted: '1',
  })
  // Field ini opsional: kalau diterima, kode order ikut ke supporter_message.
  if (input.name) form.set('supporter_name', input.name)
  if (input.message) form.set('message', input.message)

  let body: unknown = null
  let location: string | null = null
  try {
    const response = await axios.post<string>(
      `${cfg.apiBaseUrl}${PAYMENT_ENDPOINTS[cfg.gateway]}`,
      form.toString(),
      {
        timeout: 9_000,
        headers: {
          ...headers(cfg, session.cookie, page.csrf, page.version),
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        transformResponse: (raw: unknown) => raw,
        responseType: 'text',
        maxRedirects: 0,
        validateStatus: (status) => status >= 200 && status < 500,
      },
    )
    location = (response.headers?.location as string | undefined) ?? null
    const raw = String(response.data ?? '')
    if (raw.trim().startsWith('{') || raw.trim().startsWith('[')) {
      try {
        body = JSON.parse(raw)
      } catch {
        body = null
      }
    }

    if (response.status >= 400) {
      throw new TrakteerError(
        errorMessage(body) ?? `Trakteer menolak checkout (status ${response.status}).`,
        response.status,
      )
    }
  } catch (error) {
    if (error instanceof TrakteerError) throw error
    throw toTrakteerError(error, 'Gagal membuat pembayaran QRIS di Trakteer.')
  }

  let checkout = extractCheckout(body, location)
  if (!checkout.qris && !checkout.qrImageUrl && !checkout.checkoutUrl) {
    throw new TrakteerError(
      'Trakteer tidak mengembalikan QRIS atau URL checkout. Kirim respons mentah untuk menyesuaikan pemetaan field.',
    )
  }

  // Lengkapi QR dari halaman checkout kalau endpoint hanya memberi order id/URL.
  const needsQr = !checkout.qris && !checkout.qrImageUrl
  if (needsQr && (checkout.checkoutUrl || checkout.orderId)) {
    const target = checkout.checkoutUrl ?? `${cfg.baseUrl}${CHECKOUT_PATHS[cfg.gateway]}/${checkout.orderId}`
    const resolved = await fetchCheckoutPage(session, target).catch(() => null)
    if (resolved) {
      checkout = {
        qris: checkout.qris ?? resolved.qris,
        qrImageUrl: checkout.qrImageUrl ?? resolved.qrImageUrl,
        checkoutUrl: checkout.checkoutUrl ?? target,
        expiresAt: checkout.expiresAt ?? resolved.expiresAt,
        orderId: checkout.orderId ?? resolved.orderId,
      }
    }
  }

  return { gateway: cfg.gateway, quantity, amount, total, ...checkout }
}

function roundQuantity(value: number): number {
  const rounded = Math.round(value * 100) / 100
  return rounded > 0 ? rounded : 0.01
}

function toTrakteerError(error: unknown, fallback: string): TrakteerError {
  if (error instanceof ConfigError) return new TrakteerError(error.message)
  if (axios.isAxiosError(error)) {
    const status = error.response?.status ?? null
    const detail = errorMessage(error.response?.data)
    return new TrakteerError(
      detail ? `${fallback} ${detail}` : `${fallback} (status ${status ?? 'jaringan'})`,
      status,
    )
  }
  return new TrakteerError(fallback)
}
