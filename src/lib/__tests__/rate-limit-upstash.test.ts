import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@upstash/redis', () => ({
  Redis: class { constructor() { (this as any)._redis = true } },
}))
vi.mock('@upstash/ratelimit', () => {
  const limitFn = vi.fn()
  class RatelimitCtor {
    limit = limitFn
    constructor() {}
  }
  ;(RatelimitCtor as any).slidingWindow = vi.fn(() => ({}))
  return { Ratelimit: RatelimitCtor, __limitFn: limitFn }
})

describe('rateLimit with Upstash available', () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://example.upstash.io')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns success=false when Upstash reports the limit exceeded', async () => {
    const { rateLimit } = await import('@/lib/rate-limit')
    const rlMod = await import('@upstash/ratelimit')
    const limitFn = (rlMod as any).__limitFn
    limitFn.mockResolvedValue({ success: false, remaining: 0, reset: Date.now() + 1000 })

    const r = await rateLimit('upstash:key', 5, 60, false)
    expect(r.success).toBe(false)
    expect(r.remaining).toBe(0)
  })

  it('returns success=true when Upstash permits the request', async () => {
    const { rateLimit } = await import('@/lib/rate-limit')
    const rlMod = await import('@upstash/ratelimit')
    const limitFn = (rlMod as any).__limitFn
    limitFn.mockResolvedValue({ success: true, remaining: 4, reset: Date.now() + 1000 })

    const r = await rateLimit('upstash:key2', 5, 60, false)
    expect(r.success).toBe(true)
    expect(r.remaining).toBe(4)
  })

  it('failClosed=true rejects when Upstash throws, without memory fallback', async () => {
    const { rateLimit } = await import('@/lib/rate-limit')
    const rlMod = await import('@upstash/ratelimit')
    const limitFn = (rlMod as any).__limitFn
    limitFn.mockRejectedValue(new Error('redis down'))

    const r = await rateLimit('upstash:key3', 5, 60, true)
    expect(r.success).toBe(false)
  })

  it('falls back to memory when Upstash throws and failClosed=false', async () => {
    const { rateLimit } = await import('@/lib/rate-limit')
    const rlMod = await import('@upstash/ratelimit')
    const limitFn = (rlMod as any).__limitFn
    limitFn.mockRejectedValue(new Error('redis down'))

    const key = 'upstash:fallback:' + Math.random()
    const r = await rateLimit(key, 10, 60, false)
    expect(r.success).toBe(true)
  })
})