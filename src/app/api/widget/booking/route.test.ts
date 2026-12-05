import { describe, it, expect, beforeEach, vi } from 'vitest'
import { client } from '@/lib/prisma'

vi.mock('@/lib/prisma', () => ({
  client: {
    customer: { findFirst: vi.fn(), create: vi.fn() },
    booking: { create: vi.fn() },
    domain: { findUnique: vi.fn() },
  },
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn(),
  getClientIp: () => '127.0.0.1',
}))
vi.mock('@/lib/widget-auth', () => ({
  requireWidgetSession: vi.fn().mockResolvedValue({
    room: { id: 'room-1', domainId: 'domain-1', domain: { notificationEmails: [], name: 'D' }, customer: null },
  }),
}))
vi.mock('@/lib/mail', () => ({ sendMail: vi.fn() }))
vi.mock('@/lib/ics', () => ({ generateICS: vi.fn(() => '') }))
vi.mock('@/lib/slots', () => ({
  createBookingAtomic: vi.fn(),
  isBookingConflictError: vi.fn(() => false),
}))

import { POST } from './route'
import { rateLimit } from '@/lib/rate-limit'
import { createBookingAtomic, isBookingConflictError } from '@/lib/slots'

describe('booking rate limiting', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(rateLimit).mockResolvedValue({ success: true, remaining: 9 } as any)
  })

  function makeReq() {
    return new Request('http://localhost/api/widget/booking', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
      body: JSON.stringify({ startsAt: new Date(Date.now() + 3600000).toISOString(), email: 'a@b.com', name: 'A' }),
    })
  }

  it('enforces the IP limiter', async () => {
    vi.mocked(rateLimit).mockImplementation(async (key: string) => {
      if (key.startsWith('book:ip:')) return { success: false, remaining: 0 } as any
      return { success: true, remaining: 9 } as any
    })
    const res = await POST(makeReq())
    expect(res.status).toBe(429)
    expect(client.booking.create).not.toHaveBeenCalled()
  })

  it('enforces the per-session limiter even when IP succeeds', async () => {
    vi.mocked(rateLimit).mockImplementation(async (key: string) => {
      if (key.startsWith('book:room:')) return { success: false, remaining: 0 } as any
      return { success: true, remaining: 9 } as any
    })
    const res = await POST(makeReq())
    expect(res.status).toBe(429)
    expect(client.booking.create).not.toHaveBeenCalled()
  })

  it('rejects when Redis fails and failClosed is enabled', async () => {
    vi.mocked(rateLimit).mockResolvedValue({ success: false, remaining: 0 } as any)
    const res = await POST(makeReq())
    expect(res.status).toBe(429)
    expect(client.booking.create).not.toHaveBeenCalled()
  })

  it('maps exclusion-constraint races to 409 SLOT_UNAVAILABLE', async () => {
    vi.mocked(createBookingAtomic).mockRejectedValue(new Error('exclusion constraint'))
    vi.mocked(isBookingConflictError).mockReturnValue(true)

    const res = await POST(makeReq())

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: 'SLOT_UNAVAILABLE',
    })
  })
})