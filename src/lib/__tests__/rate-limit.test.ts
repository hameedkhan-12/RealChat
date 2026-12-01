import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Upstash may or may not be installed; mock both modules so the test is deterministic.
vi.mock('@upstash/redis', () => ({
  Redis: class { constructor() {} },
}))
vi.mock('@upstash/ratelimit', () => {
  const limitFn = vi.fn()
  const RatelimitCtor = vi.fn().mockImplementation(() => ({ limit: limitFn }))
  ;(RatelimitCtor as any).slidingWindow = vi.fn(() => ({}))
  return { Ratelimit: RatelimitCtor, __limitFn: limitFn }
})

import { getClientIp, rateLimit } from '@/lib/rate-limit'
import * as rlMod from '@upstash/ratelimit'

describe('rateLimit memory fallback (no Upstash configured)', () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    // Ensure Upstash is not configured so getRedis() returns null.
    delete process.env.UPSTASH_REDIS_REST_URL
    delete process.env.UPSTASH_REDIS_REST_TOKEN
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('permits up to the limit then rejects (failClosed=false)', async () => {
    const key = 'mem:test:' + Math.random()
    for (let i = 0; i < 3; i++) {
      const r = await rateLimit(key, 3, 60, false)
      expect(r.success).toBe(true)
    }
    const rejected = await rateLimit(key, 3, 60, false)
    expect(rejected.success).toBe(false)
    expect(rejected.remaining).toBe(0)
  })

  it('failClosed=true rejects immediately without memory fallback when Redis is unavailable', async () => {
    const key = 'fc:test:' + Math.random()
    const r = await rateLimit(key, 100, 60, true)
    expect(r.success).toBe(false)
    // And a subsequent call is still rejected (no counter was created).
    const r2 = await rateLimit(key, 100, 60, true)
    expect(r2.success).toBe(false)
  })

  it('resets the memory counter after the window elapses', async () => {
    vi.useFakeTimers()
    const key = 'reset:test:' + Math.random()
    await rateLimit(key, 1, 1, false)
    expect((await rateLimit(key, 1, 1, false)).success).toBe(false)
    vi.advanceTimersByTime(1100)
    expect((await rateLimit(key, 1, 1, false)).success).toBe(true)
    vi.useRealTimers()
  })
})

describe('getClientIp', () => {
  it('prefers x-vercel-forwarded-for', () => {
    const req = new Request('http://x', { headers: { 'x-vercel-forwarded-for': '1.2.3.4' } })
    expect(getClientIp(req)).toBe('1.2.3.4')
  })

  it('uses the rightmost trusted proxy entry from x-forwarded-for', () => {
    const req = new Request('http://x', {
      headers: { 'x-forwarded-for': 'spoofed, 10.0.0.1, 10.0.0.2' },
    })
    // TRUSTED_PROXY_COUNT defaults to 1 -> the entry vouched for by the trusted proxy.
    expect(getClientIp(req)).toBe('10.0.0.2')
  })

  it('falls back to x-real-ip', () => {
    const req = new Request('http://x', { headers: { 'x-real-ip': '9.9.9.9' } })
    expect(getClientIp(req)).toBe('9.9.9.9')
  })
})