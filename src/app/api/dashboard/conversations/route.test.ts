import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requireDomainAccess, listChatRooms } = vi.hoisted(() => ({
  requireDomainAccess: vi.fn(),
  listChatRooms: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ requireDomainAccess }))
vi.mock('@/server/conversations/inbox', async (orig) => ({
  ...(await orig<typeof import('@/server/conversations/inbox')>()),
  listChatRooms,
}))
vi.mock('@/lib/prisma', () => ({ client: {} }))

import { GET } from './route'
import { AuthError } from '@/lib/errors'

const DOMAIN = '11111111-1111-4111-8111-111111111111'
const req = (qs: string) => new Request(`http://localhost/api/dashboard/conversations?${qs}`)

describe('GET /api/dashboard/conversations', () => {
  beforeEach(() => vi.clearAllMocks())

  it('checks access, then returns the page with ISO dates', async () => {
    const at = new Date('2026-12-16T05:00:00Z')
    listChatRooms.mockResolvedValue({
      items: [{ id: 'r1', status: 'LIVE', createdAt: at, lastActivityAt: at, customer: { id: 'c', name: 'A', email: null, phone: null }, assignedToUserId: null, latestMessage: 'hi', project: null, qualificationStatus: null, consentAt: null, flowCompletedAt: null, pageUrl: null }],
      nextCursor: null,
    })
    const res = await GET(req(`domainId=${DOMAIN}&status=LIVE&search=%20ali%20`))
    expect(res.status).toBe(200)
    expect(requireDomainAccess).toHaveBeenCalledWith(DOMAIN)
    expect(listChatRooms).toHaveBeenCalledWith({ domainId: DOMAIN, status: 'LIVE', search: 'ali', cursor: undefined, limit: 20 })
    const body = await res.json()
    expect(body.data.items[0].lastActivityAt).toBe('2026-12-16T05:00:00.000Z')
    expect(res.headers.get('cache-control')).toContain('no-store')
  })

  it('rejects a bad status or domain id', async () => {
    expect((await GET(req(`domainId=${DOMAIN}&status=NOPE`))).status).toBe(400)
    expect((await GET(req('domainId=abc'))).status).toBe(400)
    expect(listChatRooms).not.toHaveBeenCalled()
  })

  it('does not list a website the user cannot access', async () => {
    requireDomainAccess.mockRejectedValue(new AuthError('FORBIDDEN'))
    const res = await GET(req(`domainId=${DOMAIN}`))
    expect(res.status).toBe(403)
    expect(listChatRooms).not.toHaveBeenCalled()
  })
})
