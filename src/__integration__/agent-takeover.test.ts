import { describe, it, expect, beforeEach, vi } from 'vitest'
import { getPusherServer } from '@/lib/pusher-server'

const DOMAIN_ID = '11111111-1111-4111-8111-111111111111'
const ROOM_ID = '22222222-2222-4222-8222-222222222222'

const mockClaim = vi.fn()
const mockFindFirst = vi.fn()
const mockFindUnique = vi.fn()
const mockRateLimit = vi.fn().mockResolvedValue({ success: true })

vi.mock('@/lib/prisma', () => ({
  client: {
    $executeRaw: mockClaim,
    chatRoom: {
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
    mockClaim.mockResolvedValue(1)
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
    const [sql, ...values] = mockClaim.mock.calls[0] as [TemplateStringsArray, ...unknown[]]
    // Only an unassigned BOT or WAITING_AGENT room is claimed, in one conditional UPDATE.
    expect(sql.join('?')).toMatch(/UPDATE "ChatRoom"[\s\S]*status = 'LIVE'[\s\S]*"assignedToUserId" IS NULL/)
    expect(values).toEqual(['agent-1', ROOM_ID, DOMAIN_ID, ['BOT', 'WAITING_AGENT']])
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
    mockClaim.mockResolvedValue(0)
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
    mockClaim.mockResolvedValue(0)
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.chatRoom.assignedToUserId).toBe('agent-1')
  })

  it('rejects claiming a closed room', async () => {
    mockClaim.mockResolvedValue(0)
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
    mockClaim.mockResolvedValue(1)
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
    mockClaim.mockResolvedValue(1)
    const { POST } = await import('@/app/api/agent/takeover/route')
    const res = await POST(makeReq({ domainId: DOMAIN_ID, chatRoomId: ROOM_ID }))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.chatRoom.status).toBe('LIVE')
    expect(json.chatRoom.assignedToUserId).toBe('agent-1')
  })
})

