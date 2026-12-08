import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOrderCode, parseOrderCode, safeEqual, signPayload } from '../src/code.ts'

const SECRET = 'order-secret-for-tests'

test('kode order dibuat dan ditemukan kembali dari pesan supporter', () => {
  const code = createOrderCode(SECRET)
  assert.match(code, /^ZT[23456789A-HJ-NP-Z]{9}$/)
  assert.equal(parseOrderCode(SECRET, `Order ${code}`), code)
  assert.equal(parseOrderCode(SECRET, `mantap ${code.toLowerCase()} bos`), code)
  assert.equal(parseOrderCode(SECRET, `Order ${code} · tambahan`), code)
})

test('kode dengan MAC salah atau secret lain ditolak', () => {
  const code = createOrderCode(SECRET)
  const tampered = `${code.slice(0, -1)}${code.endsWith('A') ? 'B' : 'A'}`
  assert.equal(parseOrderCode(SECRET, tampered), null)
  assert.equal(parseOrderCode('secret-lain', code), null)
  assert.equal(parseOrderCode(SECRET, 'tidak ada kode di sini'), null)
  assert.equal(parseOrderCode(SECRET, 'ZTABCDEFGHI'), null)
})

test('kode selalu unik dan bagian nonce tidak berulang', () => {
  const codes = new Set(Array.from({ length: 200 }, () => createOrderCode(SECRET)))
  assert.equal(codes.size, 200)
})

test('perbandingan token constant-time dan tanda tangan payload', () => {
  assert.equal(safeEqual('token-abc', 'token-abc'), true)
  assert.equal(safeEqual('token-abc', 'token-abd'), false)
  assert.equal(safeEqual('token-abc', 'token-abc-panjang'), false)
  assert.equal(
    signPayload('rahasia', '{"a":1}'),
    signPayload('rahasia', '{"a":1}'),
  )
  assert.notEqual(signPayload('rahasia', '{"a":1}'), signPayload('rahasia', '{"a":2}'))
})
