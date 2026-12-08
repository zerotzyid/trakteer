import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { createApp } from '../scripts/dev.mjs'

type Received = { path: string; body: string }

const seenForms: Received[] = []
const notifications: Record<string, unknown>[] = []

const PAGE_DATA = {
  component: 'creator/livetip',
  url: '/zerotzyid/gift',
  version: '9c8a7fa0d35ddbb7a9e4c7e90bb32385',
  props: {
    creator: {
      data: {
        id: 'b9073am8gj03ekzg',
        page: 'zerotzyid',
        name: 'ZeroTzy.ID',
        active_unit: {
          data: {
            id: 'kbqg5vyqrmw58nxd',
            name: 'Membership',
            price: '10000.00',
          },
        },
      },
    },
    payload: { title: 'Live Tip ZeroTzy.ID • Trakteer', isPaymentFeeBySupporter: true },
  },
}

const GIFT_HTML = `<!doctype html>
<html><head><meta name="csrf-token" content="csrf-abc"></head>
<body><div id="app" data-page='${JSON.stringify(PAGE_DATA)}'></div></body></html>`

function fakeTrakteer(): Server {
  return createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = Buffer.concat(chunks).toString('utf8')
    seenForms.push({ path: req.url ?? '', body })

    if (req.method === 'GET' && req.url === '/zerotzyid/gift') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.setHeader('Set-Cookie', ['trakteer-sess=sess-baru; Path=/', 'XSRF-TOKEN=xsrf-baru; Path=/'])
      res.end(GIFT_HTML)
      return
    }
    if (req.url === '/v2/fe/payment/total') {
      const payload = JSON.parse(body || '{}')
      const total = Math.round(Number(payload.quantity ?? 1) * 10000) + 79
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ data: { total, fee: 79 } }))
      return
    }
    if (req.url === '/v2/fe/pay/xendit/qris') {
      const form = new URLSearchParams(body)
      if (form.get('times') === '999') {
        res.statusCode = 422
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ message: 'Isian times yang dipilih tidak valid.' }))
        return
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          data: {
            order_id: 'ord_123',
            qr_string: '00020101021226670016COM.GOJEK.WWW0118936000000000000000',
            expires_at: '2026-12-08T18:30:00+07:00',
          },
        }),
      )
      return
    }
    res.statusCode = 404
    res.end('{}')
  })
}

function fakeBot(): Server {
  return createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    notifications.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    res.setHeader('Content-Type', 'application/json')
    res.end('{"ok":true}')
  })
}

async function start(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('port tidak diketahui')
  return address.port
}

function post(port: number, path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

test('alur order -> scrape Trakteer -> webhook -> notifikasi bot', async (context) => {
  const trakteer = fakeTrakteer()
  const bot = fakeBot()
  const trakteerPort = await start(trakteer)
  const botPort = await start(bot)
  const gateway = createApp()
  const gatewayPort = await start(gateway)

  const base = `http://127.0.0.1:${trakteerPort}`
  process.env.TRAKTEER_BASE_URL = base
  process.env.TRAKTEER_API_BASE_URL = base
  process.env.TRAKTEER_PAGE = 'zerotzyid'
  process.env.TRAKTEER_SESSION_COOKIE = 'trakteer_session=lama; XSRF-TOKEN=lama'
  process.env.TRAKTEER_WEBHOOK_TOKEN = 'hook-token-123'
  process.env.ORDER_SECRET = 'order-secret-test'
  process.env.BOT_API_KEY = 'bot-key-123'
  process.env.NOTIFY_URL = `http://127.0.0.1:${botPort}/notify`
  process.env.NOTIFY_SECRET = 'notify-secret'
  delete process.env.TRAKTEER_TIMES
  delete process.env.TRAKTEER_GATEWAY
  delete process.env.TELEGRAM_BOT_TOKEN
  delete process.env.TELEGRAM_CHAT_ID

  context.after(() => {
    gateway.close()
    trakteer.close()
    bot.close()
  })

  const health = await fetch(`http://127.0.0.1:${gatewayPort}/api/health`)
  assert.equal(health.status, 200)
  assert.equal((await health.json()).ok, true)

  const unauthorized = await post(gatewayPort, '/api/pay', {
    quantity: 1,
    name: 'Budi',
    email: 'budi@example.com',
  })
  assert.equal(unauthorized.status, 401)

  const invalid = await post(
    gatewayPort,
    '/api/pay',
    { amount: 500, name: 'Budi', email: 'budi@example.com' },
    { 'x-api-key': 'bot-key-123' },
  )
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error.code, 'invalid_amount')

  // Nominal bebas: Rp 1.000 = 0,1 unit dari unit Rp 10.000.
  const created = await post(
    gatewayPort,
    '/api/pay',
    { amount: 1000, name: 'Budi', email: 'budi@example.com', message: 'top up diamond' },
    { 'x-api-key': 'bot-key-123' },
  )
  assert.equal(created.status, 201)
  const payment = await created.json()
  assert.match(payment.code, /^ZT[23456789A-HJ-NP-Z]{9}$/)
  assert.equal(payment.gateway, 'xendit')
  assert.equal(payment.quantity, 0.1)
  assert.equal(payment.amount, 1000)
  assert.equal(payment.total, 1079)
  assert.match(payment.qris, /^000201/)
  assert.equal(payment.paymentRef, 'ord_123')

  const checkout = seenForms.find((entry) => entry.path === '/v2/fe/pay/xendit/qris')
  assert.ok(checkout, 'endpoint gateway QRIS harus dipanggil')
  const form = new URLSearchParams(checkout.body)
  assert.equal(form.get('creator_id'), 'b9073am8gj03ekzg')
  assert.equal(form.get('unit_id'), 'kbqg5vyqrmw58nxd')
  assert.equal(form.get('quantity'), '0.1')
  assert.equal(form.get('amount'), '1000')
  assert.equal(form.get('times'), '1')
  assert.equal(form.get('guest_email'), 'budi@example.com')
  assert.equal(form.get('payment_method'), 'qris')
  assert.equal(form.get('tos_accepted'), '1')
  assert.equal(form.get('_token'), 'csrf-abc')
  assert.match(form.get('message') ?? '', new RegExp(payment.code))

  // Cookie dari Set-Cookie halaman gift dipakai di request berikutnya.
  const totalRequest = seenForms.find((entry) => entry.path === '/v2/fe/payment/total')
  assert.ok(totalRequest)

  const rejected = await post(
    gatewayPort,
    '/api/webhook/trakteer',
    { transaction_id: 'tx-1', supporter_message: `Order ${payment.code}` },
    { 'X-Webhook-Token': 'token-palsu' },
  )
  assert.equal(rejected.status, 401)

  const tip = {
    created_at: '2026-12-08T18:05:00+07:00',
    transaction_id: 'tx-1',
    type: 'tip',
    supporter_name: 'Budi',
    supporter_message: `Order ${payment.code} · top up diamond`,
    unit: 'Membership',
    quantity: 0.1,
    price: 1000,
    net_amount: 921,
  }
  const accepted = await post(gatewayPort, '/api/webhook/trakteer', tip, {
    'X-Webhook-Token': 'hook-token-123',
  })
  assert.equal(accepted.status, 200)
  const result = await accepted.json()
  assert.equal(result.matched, true)
  assert.equal(result.code, payment.code)
  assert.equal(result.forwarded, true)

  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].code, payment.code)
  assert.equal(notifications[0].price, 1000)

  const duplicate = await post(gatewayPort, '/api/webhook/trakteer', tip, {
    'X-Webhook-Token': 'hook-token-123',
  })
  assert.equal((await duplicate.json()).duplicate, true)
  assert.equal(notifications.length, 1)

  const unmatched = await post(
    gatewayPort,
    '/api/webhook/trakteer',
    { transaction_id: 'tx-2', supporter_message: 'semangat terus' },
    { 'X-Webhook-Token': 'hook-token-123' },
  )
  assert.equal(unmatched.status, 200)
  assert.equal((await unmatched.json()).matched, false)
})

test('penolakan Trakteer (times tidak valid) diteruskan sebagai pesan yang bisa ditindaklanjuti', async (context) => {
  const trakteer = fakeTrakteer()
  const trakteerPort = await start(trakteer)
  const gateway = createApp()
  const gatewayPort = await start(gateway)

  process.env.TRAKTEER_BASE_URL = `http://127.0.0.1:${trakteerPort}`
  process.env.TRAKTEER_API_BASE_URL = `http://127.0.0.1:${trakteerPort}`
  process.env.TRAKTEER_TIMES = '999'

  context.after(() => {
    gateway.close()
    trakteer.close()
    delete process.env.TRAKTEER_TIMES
  })

  const response = await post(
    gatewayPort,
    '/api/pay',
    { amount: 1000, name: 'Budi', email: 'budi@example.com' },
    { 'x-api-key': 'bot-key-123' },
  )
  assert.equal(response.status, 502)
  const error = await response.json()
  assert.equal(error.error.code, 'trakteer_error')
  assert.match(error.error.message, /times/i)
})
