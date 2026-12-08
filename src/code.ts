import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'

// Tanpa karakter mirip: tanpa I, O, 0, 1.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const NONCE_LENGTH = 5
const MAC_LENGTH = 4
const PREFIX = 'ZT'
const CODE_PATTERN = new RegExp(`\\b${PREFIX}([${ALPHABET}]{${NONCE_LENGTH + MAC_LENGTH}})\\b`)

function mac(secret: string, nonce: string): string {
  const digest = createHmac('sha256', secret).update(nonce).digest()
  let out = ''
  for (let index = 0; index < MAC_LENGTH; index += 1) {
    out += ALPHABET[digest[index] % ALPHABET.length]
  }
  return out
}

function nonce(length = NONCE_LENGTH): string {
  let out = ''
  for (let index = 0; index < length; index += 1) {
    out += ALPHABET[randomInt(ALPHABET.length)]
  }
  return out
}

/**
 * Kode order stateless: `ZT` + 5 karakter acak + 4 karakter MAC.
 * Tidak perlu database: saat webhook masuk, MAC membuktikan kode memang
 * dibuat oleh service ini, dan kode itu sendiri yang menjadi kunci order
 * di sisi bot.
 */
export function createOrderCode(secret: string): string {
  const value = nonce()
  return `${PREFIX}${value}${mac(secret, value)}`
}

/** Cari kode order di dalam teks pesan supporter dan pastikan MAC-nya valid. */
export function parseOrderCode(secret: string, text: string): string | null {
  const match = CODE_PATTERN.exec(text.toUpperCase())
  if (!match) return null
  const body = match[1]
  const value = body.slice(0, NONCE_LENGTH)
  const signature = body.slice(NONCE_LENGTH)
  const expected = mac(secret, value)
  if (signature.length !== expected.length) return null
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
  return `${PREFIX}${body}`
}

export function signPayload(secret: string, raw: string): string {
  return `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}
