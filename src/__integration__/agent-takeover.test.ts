import { describe, it, expect, beforeEach, vi } from 'vitest'
import { getPusherServer } from '@/lib/pusher-server'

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

describe('agent takeover', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRateLimit.mockResolvedValue({ success: true })
    mockUpdateMany.mockResolvedValue({ count: 1 })
    mockFindFirst.mockResolvedValue({
      id: ROOM_ID,
      domainId: DOMAIN_ID,
      status: 'LIVE',
      assignedToUserId: 'agent-1',
      handoffRequestedAt: null,
    })
    mockFindUnique.mockResolvedValue({ id: ROOM_ID, status: 'LIVE', assignedToUserId: 'agent-1' })
  })

  it('atomically claims an unassigned WAITING_AGENT room', async () => {
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(200)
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

  it('allows an agent to take over a BOT conversation', async () => {
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.chatRoom.status).toBe('LIVE')
    expect(json.chatRoom.assignedToUserId).toBe('agent-1')
  })

  it('rejects claiming a room already owned by another agent', async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 })
    mockFindFirst.mockResolvedValue({
      id: ROOM_ID,
      domainId: DOMAIN_ID,
      status: 'LIVE',
      assignedToUserId: 'agent-2',
      handoffRequestedAt: null,
    })
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(409)
    const json = await res.json()
    expect(json.error).toBe('TAKEOVER_CONFLICT')
  })

  it('is idempotent when the same agent already owns the conversation', async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 })
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.chatRoom.assignedToUserId).toBe('agent-1')
  })

  it('rejects claiming a closed room', async () => {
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
    const json = await res.json()
    expect(json.error).toBe('ROOM_CLOSED')
  })

  it('rejects missing domainId', async () => {
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ chatRoomId: ROOM_ID }))
    expect(res.status).toBe(400)
  })

  it('rejects a malformed chatRoomId', async () => {
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: 'not-a-uuid' }))
    expect(res.status).toBe(400)
  })

  it('returns success from the committed update even if a follow-up read would fail', async () => {
    mockUpdateMany.mockResolvedValue({ count: 1 })
    mockFindFirst.mockImplementation(() => {
      throw new Error('db read failed')
    })
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.chatRoom.status).toBe('LIVE')
    expect(json.chatRoom.assignedToUserId).toBe('agent-1')
  })

  it('returns success even if Pusher publication fails', async () => {
    const fakePusher = { trigger: vi.fn().mockRejectedValue(new Error('pusher down')) }
    vi.mocked(getPusherServer).mockReturnValue(fakePusher as any)
    mockUpdateMany.mockResolvedValue({ count: 1 })
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.chatRoom.status).toBe('LIVE')
    expect(json.chatRoom.assignedToUserId).toBe('agent-1')
  })
})

