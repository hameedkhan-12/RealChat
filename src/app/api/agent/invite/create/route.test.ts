import { describe, it, expect, beforeEach, vi } from 'vitest'
import { client } from '@/lib/prisma'
import { requireUser, requireDomainAccess } from '@/lib/auth'

vi.mock('@/lib/prisma', () => ({
  client: {
    domainInvite: { create: vi.fn() },
  },
}))
vi.mock('@/lib/auth', () => ({
  requireUser: vi.fn().mockResolvedValue({ user: { id: 'u1' }, clerk: {} }),
  requireDomainAccess: vi.fn().mockResolvedValue({ user: { id: 'u1' }, membership: { role: 'OWNER' } }),
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true, remaining: 9 }),
  getClientIp: () => '127.0.0.1',
}))
vi.mock('@/lib/session', () => ({
  hashToken: (t: string) => 'hash-' + t,
}))

import { POST } from './route'

describe('invite create', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects an invalid domain UUID', async () => {
    const req = new Request('http://localhost/api/agent/invite/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domainId: 'not-a-uuid', email: 'a@b.com' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(400)
  })

  it('accepts a valid domain UUID through the owner path', async () => {
    const domainId = '11111111-2222-3333-4444-555555555555'
    vi.mocked(client.domainInvite.create).mockResolvedValue({ id: 'i1', email: 'a@b.com', expiresAt: new Date() } as any)

    const req = new Request('http://localhost/api/agent/invite/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domainId, email: 'a@b.com' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(200)
    expect(requireDomainAccess).toHaveBeenCalledWith(domainId, 'OWNER')
  })

  it('rejects unauthorized users', async () => {
    const { requireDomainAccess } = await import('@/lib/auth')
    const { AuthError } = await import('@/lib/errors')
    vi.mocked(requireDomainAccess).mockRejectedValueOnce(new AuthError('FORBIDDEN'))
    const domainId = '11111111-2222-3333-4444-555555555555'
    const req = new Request('http://localhost/api/agent/invite/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domainId, email: 'a@b.com' }),
    })
    const res = await POST(req)
    expect(res.status).toBe(403)
  })
})