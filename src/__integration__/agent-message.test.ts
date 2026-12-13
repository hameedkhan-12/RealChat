import { describe, it, expect, beforeEach, vi } from 'vitest'

const DOMAIN_ID = '11111111-1111-4111-8111-111111111111'
const ROOM_ID = '22222222-2222-4222-8222-222222222222'
const OTHER_DOMAIN_ID = '33333333-3333-4333-8333-333333333333'

const mockQueryRaw = vi.fn()
const mockFindExisting = vi.fn()
const mockCreate = vi.fn()
const mockUpdate = vi.fn()
const mockRateLimit = vi.fn().mockResolvedValue({ success: true })
const fakePusher = { trigger: vi.fn().mockResolvedValue({}) }

vi.mock('@/lib/prisma', () => ({
  client: {
    // Pre-insert channel lookup (WhatsApp preflight); these rooms are widget rooms.
    chatRoom: { findFirst: vi.fn(async () => ({ channel: 'WIDGET' })) },
    $transaction: vi.fn(async (cb: any) =>
      cb({
        $queryRaw: mockQueryRaw,
        chatMessage: { findFirst: mockFindExisting, create: mockCreate },
        chatRoom: { update: mockUpdate },
      }),
    ),
  },
}))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mockRateLimit, getClientIp: () => '1.2.3.4' }))
vi.mock('@/lib/auth', () => ({
  requireDomainAccess: vi.fn(() => Promise.resolve({ user: { id: 'agent-1' }, membership: { role: 'AGENT' } })),
}))
vi.mock('@/lib/pusher-server', () => ({
  getPusherServer: vi.fn(() => fakePusher),
  roomChannel: vi.fn(() => 'private-room-room-1'),
  domainChannel: vi.fn(() => 'private-domain-domain-1'),
}))

function makeReq(body: any) {
  return new Request('http://localhost/api/agent/message', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ domainId: DOMAIN_ID, ...body }),
  })
}

const liveRoom = {
  id: ROOM_ID,
  domainId: DOMAIN_ID,
  status: 'LIVE',
  assignedToUserId: 'agent-1',
}

describe('agent message', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRateLimit.mockResolvedValue({ success: true })
    mockQueryRaw.mockResolvedValue([liveRoom])
    mockFindExisting.mockResolvedValue(null)
    mockCreate.mockResolvedValue({
      id: 'msg-1',
      message: 'Hello',
      senderType: 'AGENT',
      senderUserId: 'agent-1',
      idempotencyKey: null,
      createdAt: new Date(),
    })
    mockUpdate.mockResolvedValue({})
    fakePusher.trigger.mockResolvedValue({})
  })

  it('sends a message as AGENT (sender type forced, not from client)', async () => {
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(
      makeReq({ chatRoomId: ROOM_ID, content: 'Hello visitor', senderType: 'VISITOR' }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          senderType: 'AGENT',
          senderUserId: 'agent-1',
          chatRoomId: ROOM_ID,
        }),
      }),
    )
  })

  it('rejects a room not assigned to this agent', async () => {
    mockQueryRaw.mockResolvedValue([{ ...liveRoom, assignedToUserId: 'agent-2' }])
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(makeReq({ chatRoomId: ROOM_ID, content: 'Hello' }))
    expect(res.status).toBe(403)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('rejects a closed conversation', async () => {
    mockQueryRaw.mockResolvedValue([{ ...liveRoom, status: 'CLOSED' }])
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(makeReq({ chatRoomId: ROOM_ID, content: 'Hello' }))
    expect(res.status).toBe(409)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('rejects a room belonging to another tenant', async () => {
    mockQueryRaw.mockResolvedValue([{ ...liveRoom, domainId: OTHER_DOMAIN_ID }])
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(makeReq({ chatRoomId: ROOM_ID, content: 'Hello' }))
    expect(res.status).toBe(404)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('rejects blank content', async () => {
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(makeReq({ chatRoomId: ROOM_ID, content: '   ' }))
    expect(res.status).toBe(400)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('returns the existing message for a retried idempotency key', async () => {
    const existing = {
      id: 'msg-existing',
      message: 'Hello',
      senderType: 'AGENT',
      senderUserId: 'agent-1',
      idempotencyKey: 'retry-1',
      createdAt: new Date(),
    }
    mockFindExisting.mockResolvedValue(existing)
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(
      makeReq({ chatRoomId: ROOM_ID, content: 'Hello', idempotencyKey: 'retry-1' }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.message.id).toBe('msg-existing')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('publishes only after the transaction commits, to the room and domain channels', async () => {
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(makeReq({ chatRoomId: ROOM_ID, content: 'Hello' }))
    expect(res.status).toBe(200)
    expect(fakePusher.trigger).toHaveBeenCalledWith(
      'private-room-room-1',
      'message.created',
      { roomId: ROOM_ID, messageId: 'msg-1' },
    )
    expect(fakePusher.trigger).toHaveBeenCalledWith(
      'private-domain-domain-1',
      'message.created',
      { roomId: ROOM_ID, messageId: 'msg-1' },
    )
  })

  it('does not publish when the message insert fails', async () => {
    mockCreate.mockRejectedValue(new Error('db down'))
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(makeReq({ chatRoomId: ROOM_ID, content: 'Hello' }))
    expect(res.status).toBe(500)
    expect(fakePusher.trigger).not.toHaveBeenCalled()
  })

  it('rejects rate limited requests', async () => {
    mockRateLimit.mockResolvedValue({ success: false })
    const { POST } = await import('@/app/api/agent/message/route')
    const res = await POST(makeReq({ chatRoomId: ROOM_ID, content: 'Hello' }))
    expect(res.status).toBe(429)
  })
})

