import { describe, it, expect, beforeEach, vi } from 'vitest'
import { requireDomainAccess } from '@/lib/auth'

const DOMAIN_ID = '11111111-1111-4111-8111-111111111111'
const ROOM_ID = '22222222-2222-4222-8222-222222222222'

const mockUpdateMany = vi.fn()
const mockFindFirst = vi.fn()
const mockFindUnique = vi.fn()
const mockRateLimit = vi.fn().mockResolvedValue({ success: true })

vi.mock('@/lib/prisma', () => ({
  client: {
    chatRoom: {
      updateMany: mockUpdateMany,
      findUnique: mockFindUnique,
      findFirst: mockFindFirst,
    },
  },
}))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mockRateLimit, getClientIp: () => '1.2.3.4' }))
vi.mock('@/lib/auth', () => ({
  requireDomainAccess: vi.fn(() => Promise.resolve({ user: { id: 'agent-1' }, membership: { role: 'AGENT' } })),
}))
vi.mock('@/lib/pusher-server', () => ({
  getPusherServer: vi.fn(() => null),
  roomChannel: vi.fn(() => 'private-room-room-1'),
  domainChannel: vi.fn(() => 'private-domain-domain-1'),
}))

function makeReq(body: any) {
  return new Request('http://localhost/api/agent/takeover', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('two-agent concurrency', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRateLimit.mockResolvedValue({ success: true })
    mockFindFirst.mockResolvedValue({
      id: ROOM_ID,
      domainId: DOMAIN_ID,
      status: 'LIVE',
      assignedToUserId: 'agent-1',
      handoffRequestedAt: null,
    })
  })

  it('only one agent can claim a room (atomic claim)', async () => {
    // Agent 1 succeeds
    mockUpdateMany.mockResolvedValueOnce({ count: 1 })
    vi.mocked(requireDomainAccess).mockResolvedValueOnce({
      user: { id: 'agent-1' },
      membership: { role: 'AGENT' },
    } as any)
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res1 = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res1.status).toBe(200)

    // Agent 2 loses - room already assigned to agent 1
    mockUpdateMany.mockResolvedValueOnce({ count: 0 })
    mockFindFirst.mockResolvedValueOnce({
      id: ROOM_ID,
      domainId: DOMAIN_ID,
      status: 'LIVE',
      assignedToUserId: 'agent-1',
      handoffRequestedAt: null,
    })
    vi.mocked(requireDomainAccess).mockResolvedValueOnce({
      user: { id: 'agent-2' },
      membership: { role: 'AGENT' },
    } as any)
    const res2 = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res2.status).toBe(409)
    const json2 = await res2.json()
    expect(json2.error).toBe('TAKEOVER_CONFLICT')
  })

  it('atomic claim uses a conditional update over claimable, unassigned states', async () => {
    mockUpdateMany.mockResolvedValue({ count: 1 })
    const { POST } = await import('@/app/api/agent/takeover/route')
    await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: {
        id: ROOM_ID,
        domainId: DOMAIN_ID,
        status: { in: ['BOT', 'WAITING_AGENT'] },
        assignedToUserId: null,
      },
      data: expect.objectContaining({ status: 'LIVE', assignedToUserId: 'agent-1' }),
    })
  })

  it('rejects claiming a CLOSED room', async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 })
    mockFindFirst.mockResolvedValue({
      id: ROOM_ID,
      domainId: DOMAIN_ID,
      status: 'CLOSED',
      assignedToUserId: null,
      handoffRequestedAt: null,
    })
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(409)
  })

  it('rejects rate limited requests', async () => {
    mockRateLimit.mockResolvedValue({ success: false })
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(429)
  })
})

