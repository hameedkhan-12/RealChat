import { describe, it, expect, beforeEach, vi } from 'vitest'
import { client } from '@/lib/prisma'
import { hashToken } from '@/lib/session'

vi.mock('@/lib/prisma', () => ({
  client: {
    booking: { findUnique: vi.fn(), update: vi.fn() },
  },
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 9 }),
  getClientIp: () => '127.0.0.1',
}))

import { POST } from './route'

const TOKEN = 'a'.repeat(40)
const TOKEN_HASH = hashToken(TOKEN)

describe('manage cancel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('accepts the correct token and cancels the booking', async () => {
    vi.mocked(client.booking.findUnique).mockResolvedValue({
      id: 'b1',
      status: 'CONFIRMED',
      manageTokenHash: TOKEN_HASH,
      cancelledAt: null,
      domainId: 'd1',
      email: 'a@b.com',
    } as any)
    vi.mocked(client.booking.update).mockResolvedValue({ id: 'b1', status: 'CANCELLED' } as any)

    const req = new Request('http://localhost/api/manage/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bookingId: '11111111-2222-3333-4444-555555555555', token: TOKEN }),
    })
    const res = await POST(req)
    expect(res.status).toBe(200)
    expect(client.booking.update).toHaveBeenCalled()
  })

  it('rejects an incorrect token without cancelling', async () => {
    vi.mocked(client.booking.findUnique).mockResolvedValue({
      id: 'b1',
      status: 'CONFIRMED',
      manageTokenHash: TOKEN_HASH,
      cancelledAt: null,
      domainId: 'd1',
      email: 'a@b.com',
    } as any)

    const req = new Request('http://localhost/api/manage/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bookingId: '11111111-2222-3333-4444-555555555555', token: 'b'.repeat(40) }),
    })
    const res = await POST(req)
    expect(res.status).toBe(403)
    expect(client.booking.update).not.toHaveBeenCalled()
  })

  it('rejects an already cancelled booking', async () => {
    vi.mocked(client.booking.findUnique).mockResolvedValue({
      id: 'b1',
      status: 'CANCELLED',
      manageTokenHash: TOKEN_HASH,
      cancelledAt: new Date(),
      domainId: 'd1',
      email: 'a@b.com',
    } as any)

    const req = new Request('http://localhost/api/manage/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bookingId: '11111111-2222-3333-4444-555555555555', token: TOKEN }),
    })
    const res = await POST(req)
    expect(res.status).toBe(409)
    expect(client.booking.update).not.toHaveBeenCalled()
  })
})