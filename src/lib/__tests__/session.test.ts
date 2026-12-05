import { describe, it, expect } from 'vitest'
import {
  createSessionToken,
  hashToken,
  safeEqual,
  parseSessionTokenKey,
  sessionTokenAad,
  encryptSessionToken,
  decryptSessionToken,
} from '@/lib/session'

const KEY_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const OTHER_KEY_HEX = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210'
const AAD = sessionTokenAad('domain-1', 'room-1')

describe('session utilities', () => {
  describe('createSessionToken', () => {
    it('returns token and hash', () => {
      const result = createSessionToken()
      expect(result.token).toBeDefined()
      expect(result.hash).toBeDefined()
      expect(typeof result.token).toBe('string')
      expect(typeof result.hash).toBe('string')
      expect(result.token).toHaveLength(64) // 32 bytes hex = 64 chars
      expect(result.hash).toHaveLength(64) // SHA-256 hex = 64 chars
      expect(result.token).not.toBe(result.hash)
    })
    it('generates unique tokens', () => {
      const t1 = createSessionToken().token
      const t2 = createSessionToken().token
      expect(t1).not.toBe(t2)
    })
  })

  describe('hashToken', () => {
    it('hashes consistently', () => {
      const h1 = hashToken('test-token')
      const h2 = hashToken('test-token')
      expect(h1).toBe(h2)
    })
    it('produces different hashes for different inputs', () => {
      expect(hashToken('a')).not.toBe(hashToken('b'))
    })
  })

  describe('parseSessionTokenKey', () => {
    it('accepts a 64-character hex key', () => {
      expect(parseSessionTokenKey(KEY_HEX)).toHaveLength(32)
    })

    it('accepts a base64 key', () => {
      const base64 = Buffer.from(KEY_HEX, 'hex').toString('base64')
      expect(parseSessionTokenKey(base64)).toHaveLength(32)
    })

    it('accepts a base64url key', () => {
      const base64url = Buffer.from(KEY_HEX, 'hex').toString('base64url')
      expect(parseSessionTokenKey(base64url)).toHaveLength(32)
    })

    it('rejects keys that do not decode to 32 bytes', () => {
      expect(() => parseSessionTokenKey('too-short')).toThrow(/32 bytes/)
      expect(() => parseSessionTokenKey('abc!')).toThrow(/base64/)
    })
  })

  describe('session token encryption', () => {
    const key = parseSessionTokenKey(KEY_HEX)
    const token = createSessionToken().token

    it('round-trips the exact token', () => {
      const ciphertext = encryptSessionToken(token, key, AAD)
      expect(ciphertext).not.toContain(token)
      expect(decryptSessionToken(ciphertext, key, AAD)).toBe(token)
    })

    it('produces a different ciphertext for the same token each time', () => {
      const a = encryptSessionToken(token, key, AAD)
      const b = encryptSessionToken(token, key, AAD)
      expect(a).not.toBe(b)
      expect(decryptSessionToken(a, key, AAD)).toBe(token)
      expect(decryptSessionToken(b, key, AAD)).toBe(token)
    })

    it('rejects a tampered ciphertext', () => {
      const ciphertext = encryptSessionToken(token, key, AAD)
      const parts = ciphertext.split('.')
      // Flip a tag bit (not trailing padding bits, which can be ignored).
      parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1)
      expect(decryptSessionToken(parts.join('.'), key, AAD)).toBeNull()
    })

    it('rejects a different key or a different room', () => {
      const ciphertext = encryptSessionToken(token, key, AAD)
      expect(decryptSessionToken(ciphertext, parseSessionTokenKey(OTHER_KEY_HEX), AAD)).toBeNull()
      expect(
        decryptSessionToken(ciphertext, key, sessionTokenAad('domain-1', 'room-2')),
      ).toBeNull()
      expect(decryptSessionToken(ciphertext, key, sessionTokenAad('domain-2', 'room-1'))).toBeNull()
    })

    it('rejects malformed payloads', () => {
      expect(decryptSessionToken('', key, AAD)).toBeNull()
      expect(decryptSessionToken('v1.not-enough', key, AAD)).toBeNull()
      expect(decryptSessionToken('v2.a.b.c', key, AAD)).toBeNull()
    })
  })

  describe('safeEqual', () => {
    it('returns true for equal strings', () => {
      expect(safeEqual('abc', 'abc')).toBe(true)
    })
    it('returns false for different strings', () => {
      expect(safeEqual('abc', 'abd')).toBe(false)
    })
    it('returns false for different lengths', () => {
      expect(safeEqual('abc', 'abcd')).toBe(false)
    })
    it('returns false for empty vs non-empty', () => {
      expect(safeEqual('', 'a')).toBe(false)
      expect(safeEqual('a', '')).toBe(false)
    })
  })
})
