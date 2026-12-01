import { describe, it, expect, beforeEach, vi } from 'vitest'

const fakePusher = { trigger: vi.fn() }

const mockUpdateMany = vi.fn()
const mockFindFirst = vi.fn()

vi.mock('@/lib/prisma', () => ({
  client: {
    chatRoom: {
      updateMany: mockUpdateMany,
      findFirst: mockFindFirst,
    },
  },
}))

vi.mock('@/lib/pusher-server', () => ({
  getPusherServer: vi.fn(() => fakePusher),
  roomChannel: vi.fn((id: string) => `private-room-${id}`),
  domainChannel: vi.fn((id: string) => `private-domain-${id}`),
}))

describe('realtime event publication', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fakePusher.trigger.mockResolvedValue({})
  })

  it('publishes a committed message to the room and domain channels', async () => {
    const { publishMessageCreated } = await import('@/server/conversation-ownership')
    await publishMessageCreated('room-1', 'msg-1', 'domain-1')

    expect(fakePusher.trigger).toHaveBeenCalledWith(
      'private-room-room-1',
      'message.created',
      { roomId: 'room-1', messageId: 'msg-1' },
    )
    expect(fakePusher.trigger).toHaveBeenCalledWith(
      'private-domain-domain-1',
      'message.created',
      { roomId: 'room-1', messageId: 'msg-1' },
    )
  })

  it('does not include message content in the event payload', async () => {
    const { publishMessageCreated } = await import('@/server/conversation-ownership')
    await publishMessageCreated('room-1', 'msg-1', 'domain-1')

    for (const call of fakePusher.trigger.mock.calls) {
      const payload = call[2]
      expect(Object.keys(payload).sort()).toEqual(['messageId', 'roomId'])
    }
  })

  it('swallows a Pusher failure so a committed write is never reported as failed', async () => {
    fakePusher.trigger.mockRejectedValue(new Error('pusher down'))
    const { publishMessageCreated } = await import('@/server/conversation-ownership')

    await expect(publishMessageCreated('room-1', 'msg-1', 'domain-1')).resolves.toBeUndefined()
  })

  it('still attempts the domain channel when the room channel fails', async () => {
    fakePusher.trigger
      .mockRejectedValueOnce(new Error('room channel down'))
      .mockResolvedValueOnce({})
    const { publishMessageCreated } = await import('@/server/conversation-ownership')

    await publishMessageCreated('room-1', 'msg-1', 'domain-1')

    expect(fakePusher.trigger).toHaveBeenCalledTimes(2)
    expect(fakePusher.trigger).toHaveBeenLastCalledWith(
      'private-domain-domain-1',
      'message.created',
      { roomId: 'room-1', messageId: 'msg-1' },
    )
  })

  it('publishes room.updated to both channels after a committed takeover', async () => {
    mockUpdateMany.mockResolvedValue({ count: 1 })
    const { takeOverConversation } = await import('@/server/conversation-ownership')

    const result = await takeOverConversation('room-1', 'domain-1', 'agent-1')
    expect(result.chatRoom.status).toBe('LIVE')

    expect(fakePusher.trigger).toHaveBeenCalledWith(
      'private-room-room-1',
      'room.updated',
      expect.objectContaining({ roomId: 'room-1', status: 'LIVE', assignedToUserId: 'agent-1' }),
    )
    expect(fakePusher.trigger).toHaveBeenCalledWith(
      'private-domain-domain-1',
      'room.updated',
      expect.objectContaining({ roomId: 'room-1', status: 'LIVE', assignedToUserId: 'agent-1' }),
    )
  })

  it('does not publish room.updated when the takeover loses the race', async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 })
    mockFindFirst.mockResolvedValue({
      id: 'room-1',
      domainId: 'domain-1',
      status: 'LIVE',
      assignedToUserId: 'other-agent',
      handoffRequestedAt: null,
    })
    const { takeOverConversation, TakeoverConflictError } = await import(
      '@/server/conversation-ownership'
    )

    await expect(takeOverConversation('room-1', 'domain-1', 'agent-1')).rejects.toBeInstanceOf(
      TakeoverConflictError,
    )
    expect(fakePusher.trigger).not.toHaveBeenCalled()
  })
})
