import { describe, expect, it } from 'vitest'
import { emailKey, phoneKey } from './contact-keys'

describe('contact keys', () => {
  it('gives every way of writing a Pakistani number the same key', () => {
    for (const raw of ['0300-1234567', '03001234567', '+92 300 1234567', '0092 300 1234567', '3001234567', '923001234567']) {
      expect(phoneKey(raw)).toBe('923001234567')
    }
  })
  it('keeps foreign numbers and drops junk', () => {
    expect(phoneKey('+971 50 123 4567')).toBe('971501234567')
    expect(phoneKey('123')).toBeNull()
    expect(phoneKey(undefined)).toBeNull()
  })
  it('lowercases and trims emails, drops invalid ones', () => {
    expect(emailKey('  Ali.Khan@Example.COM ')).toBe('ali.khan@example.com')
    expect(emailKey('ali at example')).toBeNull()
    expect(emailKey(null)).toBeNull()
  })
})
