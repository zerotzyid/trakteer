// Probe: memakai cookie sesi asli untuk membuat SATU pembayaran QRIS sungguhan
// dan mencetak bentuk respons mentahnya, supaya pemetaan field di
// src/trakteer.ts bisa dipastikan.
//
// Jalankan:
//   npm run probe              # buat 1 invoice QRIS sungguhan
//   npm run probe -- --dry-run # hanya ambil halaman gift + total, tanpa checkout
//
// Butuh di .env / environment: TRAKTEER_SESSION_COOKIE (+ opsional
// TRAKTEER_PAGE, TRAKTEER_GATEWAY, TRAKTEER_AMOUNT, TRAKTEER_TIMES).

import axios from 'axios'
import { load } from 'cheerio'
import {
  CHECKOUT_PATHS,
  PAYMENT_ENDPOINTS,
  mergeCookies,
  parseGiftPage,
} from '../src/trakteer.ts'

const page = process.env.TRAKTEER_PAGE ?? 'zerotzyid'
const base = (process.env.TRAKTEER_BASE_URL ?? 'https://trakteer.id').replace(/\/+$/, '')
const apiBase = (process.env.TRAKTEER_API_BASE_URL ?? 'https://api.trakteer.id').replace(/\/+$/, '')
const cookie = (process.env.TRAKTEER_SESSION_COOKIE ?? '').trim()
const gateway = ['xendit', 'midtrans', 'flip'].includes(process.env.TRAKTEER_GATEWAY)
  ? process.env.TRAKTEER_GATEWAY
  : 'xendit'
const amount = Number(process.env.TRAKTEER_AMOUNT ?? 1000)
const dryRun = process.argv.includes('--dry-run')
const MAX_RAW = 4000

if (!cookie) {
  console.error('TRAKTEER_SESSION_COOKIE kosong. Isi dulu di .env atau environment.')
  process.exit(1)
}
if (Number(process.versions.node.split('.')[0]) < 23) {
  console.warn('Catatan: skrip ini mengimpor modul .ts, butuh Node 23+ (Node 24 disarankan).')
}

function title(text) {
  console.log(`\n${'='.repeat(70)}\n${text}\n${'='.repeat(70)}`)
}

function clip(text, limit = MAX_RAW) {
  const value = String(text ?? '')
  return value.length > limit ? `${value.slice(0, limit)}\n… (${value.length - limit} karakter lagi)` : value
}

function raw(label, text) {
  console.log(`\n--- ${label} ---`)
  console.log(clip(text))
}

function cookieNames(value) {
  return String(value ?? '')
    .split(';')
    .map((part) => part.split('=')[0].trim())
    .filter((name) => name && name.toLowerCase() !== 'path' && name.toLowerCase() !== 'domain')
}

// Nama cookie dari header Set-Cookie (hanya pasangan pertama tiap header).
function setCookieNames(list) {
  return list
    .map((raw) => String(raw).split(';')[0].split('=')[0].trim())
    .filter(Boolean)
}

function headerSummary(headers) {
  const wanted = ['content-type', 'location', 'x-inertia', 'x-inertia-location', 'set-cookie']
  const out = {}
  for (const key of wanted) {
    const value = headers?.[key]
    if (!value) continue
    out[key] = key === 'set-cookie' ? setCookieNames(Array.isArray(value) ? value : [value]) : value
  }
  return out
}

// Daftar path scalar dari JSON, untuk menemukan key yang perlu dipetakan.
function pathsOf(value, prefix = '', out = new Set(), depth = 0) {
  if (depth > 8) return out
  if (value === null || typeof value !== 'object') {
    if (prefix) out.add(prefix)
    return out
  }
  if (Array.isArray(value)) {
    if (value.length === 0) out.add(`${prefix}[]`)
    for (const entry of value.slice(0, 3)) pathsOf(entry, `${prefix}[]`, out, depth + 1)
    return out
  }
  for (const [key, entry] of Object.entries(value)) {
    pathsOf(entry, prefix ? `${prefix}.${key}` : key, out, depth + 1)
  }
  return out
}

function tryJson(text) {
  const value = String(text ?? '').trim()
  if (!value.startsWith('{') && !value.startsWith('[')) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function redactCsrf(token) {
  if (!token) return null
  return `${token.slice(0, 4)}…${token.slice(-2)} (panjang ${token.length}, disensor)`
}

async function main() {
  console.log(`Probe Trakteer — page=${page} gateway=${gateway} nominal=Rp${amount}`)
  console.log(`Base: ${base}  API: ${apiBase}`)
  console.log(`Cookie terkirim: ${cookieNames(cookie).join(', ')}`)
  console.log(dryRun ? 'Mode: DRY RUN (tidak membuat invoice)' : 'Mode: SUNGGUHAN (membuat 1 invoice QRIS)')

  // ---------------------------------------------------------------- 1. gift
  title('1. GET halaman gift')
  const giftUrl = `${base}/${page}/gift`
  let sessionCookie = cookie
  let giftHtml = ''
  try {
    const response = await axios.get(giftUrl, {
      timeout: 15_000,
      headers: {
        Cookie: cookie,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
        Referer: giftUrl,
      },
      responseType: 'text',
      transformResponse: (raw) => raw,
      validateStatus: () => true,
    })
    const setCookie = response.headers?.['set-cookie']
    const list = Array.isArray(setCookie) ? setCookie.map(String) : setCookie ? [setCookie] : []
    sessionCookie = mergeCookies(cookie, list)
    giftHtml = String(response.data ?? '')
    console.log(`status: ${response.status}`)
    console.log(`headers: ${JSON.stringify(headerSummary(response.headers))}`)
    console.log(`set-cookie baru: ${setCookieNames(list).join(', ') || '(tidak ada)'}`)
    console.log(`panjang HTML: ${giftHtml.length}`)
  } catch (error) {
    console.error('Gagal membuka halaman gift:', error.message)
    process.exit(1)
  }

  const parsed = parseGiftPage(giftHtml, process.env.TRAKTEER_CSRF_TOKEN)
  title('1b. Hasil parseGiftPage (yang dipakai src/trakteer.ts)')
  console.log(JSON.stringify({ ...parsed, csrf: redactCsrf(parsed.csrf) }, null, 2))

  const $ = load(giftHtml)
  const pageData = tryJson($('[data-page]').first().attr('data-page') ?? '')
  title('1c. props Inertia mentah (untuk cek nama field)')
  console.log(clip(JSON.stringify(pageData?.props ?? pageData ?? '(data-page tidak ditemukan)', null, 2), 2500))

  title('1d. Field form di halaman gift')
  const fields = []
  $('input,select,textarea').each((_, element) => {
    const node = $(element)
    fields.push(
      `${node.prop('tagName')?.toLowerCase()} name=${node.attr('name') ?? '-'} id=${node.attr('id') ?? '-'} type=${
        node.attr('type') ?? '-'
      }`,
    )
  })
  console.log(fields.length ? fields.join('\n') : '(tidak ada input statis — form dirender JS/Livewire)')
  const buttons = $('button')
    .map((_, element) => $(element).text().trim().replace(/\s+/g, ' '))
    .get()
    .filter(Boolean)
  console.log(`\ntombol: ${buttons.join(' | ') || '-'}`)

  if (!parsed.creatorId || !parsed.unitId) {
    console.error('\ncreator/unit tidak terbaca — perbaiki parseGiftPage dulu sebelum lanjut.')
    process.exit(1)
  }

  const quantity = Number((amount / parsed.unitPrice).toFixed(2))
  const times = process.env.TRAKTEER_TIMES ?? parsed.times[0] ?? '1'
  const csrfHeader = parsed.csrf ? { 'X-CSRF-TOKEN': parsed.csrf } : {}

  function headers(extra = {}) {
    const out = {
      Cookie: sessionCookie,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      Referer: giftUrl,
      Origin: base,
      'X-Requested-With': 'XMLHttpRequest',
      ...csrfHeader,
    }
    if (parsed.version) {
      out['X-Inertia'] = 'true'
      out['X-Inertia-Version'] = parsed.version
    }
    return { ...out, ...extra }
  }

  // --------------------------------------------------------------- 2. total
  title('2. POST /v2/fe/payment/total')
  const totalBody = {
    creator_id: parsed.creatorId,
    unit_id: parsed.unitId,
    quantity,
    amount,
    times,
    payment_method: 'qris',
    is_payment_fee_by_supporter: parsed.feeBySupporter,
  }
  console.log(`body: ${JSON.stringify(totalBody)}`)
  try {
    const response = await axios.post(`${apiBase}/v2/fe/payment/total`, totalBody, {
      timeout: 15_000,
      headers: headers({ 'Content-Type': 'application/json' }),
      validateStatus: () => true,
    })
    console.log(`status: ${response.status}`)
    raw('responsive mentah', typeof response.data === 'string' ? response.data : JSON.stringify(response.data))
    const json = typeof response.data === 'string' ? tryJson(response.data) : response.data
    if (json) console.log(`\npath: ${[...pathsOf(json)].join('\n      ')}`)
  } catch (error) {
    console.error('Gagal:', error.message)
  }

  if (dryRun) {
    title('Selesai (dry run)')
    console.log('Hapus --dry-run untuk membuat invoice QRIS sungguhan.')
    return
  }

  // --------------------------------------------------------------- 3. bayar
  title(`3. POST ${PAYMENT_ENDPOINTS[gateway]} (membuat invoice sungguhan)`)
  const form = new URLSearchParams({
    _token: parsed.csrf ?? '',
    creator_id: parsed.creatorId,
    unit_id: parsed.unitId,
    quantity: String(quantity),
    amount: String(amount),
    times,
    guest_email: process.env.TRAKTEER_PROBE_EMAIL ?? 'probe@example.com',
    payment_method: 'qris',
    tos_accepted: '1',
  })
  const formShown = new URLSearchParams(form)
  if (formShown.has('_token')) formShown.set('_token', '<disensor>')
  console.log(`form: ${formShown.toString()}`)

  let checkoutUrl = null
  let orderId = null
  try {
    const response = await axios.post(`${apiBase}${PAYMENT_ENDPOINTS[gateway]}`, form.toString(), {
      timeout: 20_000,
      headers: headers({ 'Content-Type': 'application/x-www-form-urlencoded' }),
      validateStatus: () => true,
      maxRedirects: 0,
      responseType: 'text',
      transformResponse: (raw) => raw,
    })
    console.log(`status: ${response.status}`)
    console.log(`headers: ${JSON.stringify(headerSummary(response.headers))}`)
    raw('responsive mentah', response.data)

    const json = tryJson(response.data)
    const location = response.headers?.location ?? response.headers?.['x-inertia-location'] ?? null
    if (json) {
      console.log(`\npath: ${[...pathsOf(json)].join('\n      ')}`)
      orderId = findFirst(json, ['order_id', 'orderId', 'transaction_id', 'transactionId', 'invoice_id'])
      checkoutUrl =
        findFirst(json, ['checkout_url', 'checkoutUrl', 'invoice_url', 'payment_url', 'redirect_url', 'url', 'redirect']) ??
        location
    } else {
      checkoutUrl = location
      raw('HTML mentah', response.data, 2000)
    }
  } catch (error) {
    console.error('Gagal:', error.message)
    return
  }

  // ------------------------------------------------------------- 4. checkout
  title('4. Buka halaman checkout (mencari QR)')
  console.log(`order id: ${orderId ?? '-'}`)
  const target =
    checkoutUrl ??
    (orderId ? `${base}${CHECKOUT_PATHS[gateway]}/${orderId}` : null)
  if (!target) {
    console.log('Tidak ada URL checkout/order id di respons. Cek path di atas dan sesuaikan pemetaan.')
    return
  }
  console.log(`target: ${target}`)
  try {
    const response = await axios.get(target, {
      timeout: 20_000,
      headers: headers({ Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' }),
      validateStatus: () => true,
      responseType: 'text',
      transformResponse: (raw) => raw,
      maxRedirects: 0,
    })
    console.log(`status: ${response.status}`)
    console.log(`headers: ${JSON.stringify(headerSummary(response.headers))}`)
    const json = tryJson(response.data)
    if (json) {
      raw('props checkout mentah', JSON.stringify(json, null, 2))
      console.log(`\npath: ${[...pathsOf(json)].join('\n      ')}`)
    } else {
      const $checkout = load(String(response.data ?? ''))
      const images = $checkout('img[src*="qr" i]')
        .map((_, element) => $checkout(element).attr('src'))
        .get()
      const codes = $checkout('code, [data-qr-string]')
        .map((_, element) => $checkout(element).text().trim() || $checkout(element).attr('data-qr-string'))
        .get()
        .filter((text) => text && text.length > 10)
      console.log(`img QR: ${images.join(' | ') || '-'}`)
      console.log(`string QR: ${codes.slice(0, 2).join(' | ').slice(0, 120) || '-'}`)
      raw('HTML checkout (potongan)', response.data, 2000)
    }
  } catch (error) {
    console.error('Gagal:', error.message)
  }

  title('Selesai')
  console.log('Tempel keluarannya (token sudah disensor) untuk menyamakan pemetaan field di src/trakteer.ts.')
}

function findFirst(value, keys) {
  if (value === null || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findFirst(entry, keys)
      if (found) return found
    }
    return null
  }
  for (const [key, entry] of Object.entries(value)) {
    if (keys.includes(key) && typeof entry === 'string' && entry.trim() !== '') return entry.trim()
  }
  for (const entry of Object.values(value)) {
    const found = findFirst(entry, keys)
    if (found) return found
  }
  return null
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
