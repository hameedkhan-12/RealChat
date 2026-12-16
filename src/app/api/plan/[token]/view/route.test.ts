import { beforeEach, describe, expect, it, vi } from 'vitest'

const { recordPaymentPlanView, rateLimit } = vi.hoisted(() => ({
  recordPaymentPlanView: vi.fn(),
  rateLimit: vi.fn(),
}))
vi.mock('@/server/payment-plans', () => ({ recordPaymentPlanView }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit, getClientIp: () => '1.2.3.4' }))

import { POST } from './route'

const PHONE = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'
const call = (ua: string | null) =>
  POST(new Request('http://localhost/api/plan/abc/view', { method: 'POST', headers: ua ? { 'user-agent': ua } : {} }), {
    params: Promise.resolve({ token: 'abc' }),
  })

describe('POST /api/plan/[token]/view', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rateLimit.mockResolvedValue({ success: true })
  })

  it('counts a real browser and answers 204', async () => {
    const res = await call(PHONE)
    expect(res.status).toBe(204)
    expect(recordPaymentPlanView).toHaveBeenCalledWith('abc')
  })

  it('ignores crawlers and rate-limited repeats, still 204', async () => {
    expect((await call('WhatsApp/2.23')).status).toBe(204)
    expect((await call(null)).status).toBe(204)
    rateLimit.mockResolvedValue({ success: false })
    expect((await call(PHONE)).status).toBe(204)
    expect(recordPaymentPlanView).not.toHaveBeenCalled()
  })
})
