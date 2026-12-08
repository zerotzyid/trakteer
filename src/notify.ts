import axios from 'axios'
import { signPayload } from './code.ts'
import { readEnv } from './env.ts'

export type TipEvent = {
  event: 'trakteer.tip'
  code: string | null
  matched: boolean
  transactionId: string | null
  supporterName: string | null
  message: string | null
  unit: string | null
  quantity: number | null
  price: number | null
  netAmount: number | null
  createdAt: string | null
  receivedAt: string
}

export type DeliveryResult = {
  forwarded: boolean
  telegram: boolean
  errors: string[]
}

/**
 * Bot menerima event ini untuk menandai order lunas. Tanpa database,
 * kode order (yang sudah ber-MAC) adalah satu-satunya kunci penghubung.
 */
export async function deliver(event: TipEvent): Promise<DeliveryResult> {
  const result: DeliveryResult = { forwarded: false, telegram: false, errors: [] }
  const body = JSON.stringify(event)

  const notifyUrl = readEnv('NOTIFY_URL')
  if (notifyUrl) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    const secret = readEnv('NOTIFY_SECRET')
    if (secret) headers['X-Signature'] = signPayload(secret, body)
    try {
      await axios.post(notifyUrl, body, { headers, timeout: 5_000 })
      result.forwarded = true
    } catch (error) {
      result.errors.push(
        axios.isAxiosError(error)
          ? `NOTIFY_URL gagal (status ${error.response?.status ?? 'jaringan'}).`
          : 'NOTIFY_URL gagal dipanggil.',
      )
    }
  }

  const botToken = readEnv('TELEGRAM_BOT_TOKEN')
  const chatId = readEnv('TELEGRAM_CHAT_ID')
  if (botToken && chatId) {
    const text = [
      event.matched ? `✅ Pembayaran masuk ${event.code}` : '⚠️ Pembayaran tanpa kode order',
      event.price !== null ? `Nominal: Rp${event.price.toLocaleString('id-ID')}` : null,
      event.supporterName ? `Dari: ${event.supporterName}` : null,
      event.transactionId ? `Transaksi: ${event.transactionId}` : null,
    ]
      .filter(Boolean)
      .join('\n')
    try {
      await axios.post(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        { chat_id: chatId, text, disable_web_page_preview: true },
        { timeout: 5_000 },
      )
      result.telegram = true
    } catch {
      result.errors.push('Notifikasi Telegram gagal dikirim.')
    }
  }

  return result
}
