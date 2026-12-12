import { describe, it, expect, beforeEach, vi } from 'vitest'
import { client } from '@/lib/prisma'

vi.mock('@/lib/prisma', () => ({
  client: {
    booking: { findMany: vi.fn().mockResolvedValue([]), update: vi.fn() },
    chatRoom: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    leadFollowUp: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    domain: { findUnique: vi.fn().mockResolvedValue({ notificationEmails: [] }) },
    whatsAppConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    communicationDelivery: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
  },
}))
vi.mock('@/lib/mail', () => ({ sendMail: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 9 }),
  getClientIp: () => '127.0.0.1',
}))

import { POST } from './route'
import { getEnv } from '@/env'
vi.mock('@/env', () => ({ getEnv: vi.fn() }))

describe('cron housekeeping', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getEnv).mockReturnValue({
      CRON_SECRET: 'top-secret',
      RETENTION_DAYS: 365,
      NODE_ENV: 'test',
    } as any)
  })

  it('rejects when CRON_SECRET is missing', async () => {
    vi.mocked(getEnv).mockReturnValue({ CRON_SECRET: undefined, RETENTION_DAYS: 365, NODE_ENV: 'test' } as any)
    const req = new Request('http://localhost/api/cron/housekeeping', {
      method: 'POST',
      headers: { authorization: 'Bearer x' },
    })
    const res = await POST(req)
    expect(res.status).toBe(500)
  })

  it('rejects an invalid secret', async () => {
    const req = new Request('http://localhost/api/cron/housekeeping', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong' },
    })
    const res = await POST(req)
    expect(res.status).toBe(401)
  })

  it('permits the operation with a valid secret', async () => {
    const req = new Request('http://localhost/api/cron/housekeeping', {
      method: 'POST',
      headers: { authorization: 'Bearer top-secret' },
    })
    const res = await POST(req)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
  })

  it('does not log the secret value', async () => {
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const req = new Request('http://localhost/api/cron/housekeeping', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong' },
    })
    await POST(req)
    const logged = logSpy.mock.calls.map((c) => JSON.stringify(c)).join(' ')
    expect(logged).not.toContain('top-secret')
    logSpy.mockRestore()
  })
})