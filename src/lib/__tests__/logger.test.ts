import { describe, it, expect, vi, afterEach } from 'vitest'
import { logger } from '@/lib/logger'

function lastPayload(spy: ReturnType<typeof vi.spyOn>) {
  const call = spy.mock.calls.at(-1)
  expect(call).toBeDefined()
  return JSON.parse(String(call![0]))
}

describe('structured logger redaction', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('redacts tokens, secrets, authorization, cookies and API keys', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    logger.info('test', {
      token: 'plaintext-token',
      sessionToken: 'plaintext-token',
      secret: 'shh',
      password: 'hunter2',
      authorization: 'Bearer abc',
      cookie: 'session=abc',
      apiKey: 'key-123',
      api_key: 'key-456',
    })

    const payload = lastPayload(info)
    for (const value of Object.values(payload.meta)) {
      expect(value).toBe('[redacted]')
    }
    expect(JSON.stringify(payload)).not.toContain('plaintext-token')
    expect(JSON.stringify(payload)).not.toContain('Bearer abc')
  })

  it('redacts visitor data by key and inside string values', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    logger.warn('test', {
      email: 'visitor@example.com',
      phone: '+1 555 123 4567',
      message: 'my private question',
      nested: { customerName: 'Ada', note: 'call +1 555 123 4567 or a@b.co' },
    })

    const payload = lastPayload(warn)
    expect(payload.meta.email).toBe('[redacted]')
    expect(payload.meta.phone).toBe('[redacted]')
    expect(payload.meta.message).toBe('[redacted]')
    expect(payload.meta.nested.customerName).toBe('[redacted]')
    expect(payload.meta.nested.note).toBe('call [redacted-phone] or [redacted-email]')
    expect(JSON.stringify(payload)).not.toContain('visitor@example.com')
  })

  it('keeps non-sensitive operational identifiers for correlation', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    logger.error('test', { roomId: 'room-1', domainId: 'domain-1', status: 409 })

    const payload = lastPayload(error)
    expect(payload.meta).toMatchObject({ roomId: 'room-1', domainId: 'domain-1', status: 409 })
  })
})
