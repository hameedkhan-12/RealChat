import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { resetEnvCacheForTests } from '@/env'
import { signWebhook, verifyWebhookSignature, generateWebhookSecret } from '@/server/webhooks/signing'
import { isPrivateAddress, parseWebhookUrl } from '@/server/webhooks/url-safety'

afterEach(() => {
  vi.unstubAllEnvs()
  resetEnvCacheForTests()
})

describe('webhook signing', () => {
  const secret = generateWebhookSecret()
  const body = JSON.stringify({ id: 'evt', type: 'lead.created' })

  it('verifies its own signature and rejects tampering, other secrets and old timestamps', () => {
    const now = 1_800_000_000
    const header = signWebhook(secret, now, body)
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/)
    expect(verifyWebhookSignature(secret, header, body, now)).toBe(true)
    expect(verifyWebhookSignature(secret, header, body.replace('lead', 'leaf'), now)).toBe(false)
    expect(verifyWebhookSignature(generateWebhookSecret(), header, body, now)).toBe(false)
    expect(verifyWebhookSignature(secret, header, body, now + 301)).toBe(false)
    expect(verifyWebhookSignature(secret, 'v1=abc', body, now)).toBe(false)
  })

  it('makes distinct, prefixed secrets', () => {
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/)
    expect(generateWebhookSecret()).not.toBe(secret)
  })
})

describe('webhook URL safety', () => {
  it.each([
    ['127.0.0.1', true],
    ['10.1.2.3', true],
    ['172.20.0.1', true],
    ['192.168.1.10', true],
    ['169.254.169.254', true],
    ['100.64.0.1', true],
    ['0.0.0.0', true],
    ['::1', true],
    ['fd00::1', true],
    ['fe80::1', true],
    ['::ffff:10.0.0.1', true],
    ['8.8.8.8', false],
    ['172.32.0.1', false],
    ['2606:4700::1111', false],
  ])('isPrivateAddress(%s) is %s', (ip, expected) => {
    expect(isPrivateAddress(ip)).toBe(expected)
  })

  it('accepts public https URLs only', () => {
    expect(parseWebhookUrl(' https://crm.example.com/hook?x=1 ').toString()).toBe('https://crm.example.com/hook?x=1')
    expect(() => parseWebhookUrl('http://crm.example.com/hook')).toThrow('WEBHOOK_URL_NOT_HTTPS')
    expect(() => parseWebhookUrl('https://localhost/hook')).toThrow('WEBHOOK_URL_PRIVATE')
    expect(() => parseWebhookUrl('https://10.0.0.5/hook')).toThrow('WEBHOOK_URL_PRIVATE')
    expect(() => parseWebhookUrl('https://[::1]/hook')).toThrow('WEBHOOK_URL_PRIVATE')
    expect(() => parseWebhookUrl('https://user:pw@crm.example.com/')).toThrow('WEBHOOK_URL_INVALID')
    expect(() => parseWebhookUrl('not a url')).toThrow('WEBHOOK_URL_INVALID')
  })

  it('allows local http targets only when explicitly enabled', () => {
    vi.stubEnv('WEBHOOKS_ALLOW_PRIVATE_URLS', 'true')
    resetEnvCacheForTests()
    expect(parseWebhookUrl('http://127.0.0.1:4000/hook').hostname).toBe('127.0.0.1')
  })
})
