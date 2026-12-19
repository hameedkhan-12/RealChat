import { describe, it, expect, afterEach, vi } from 'vitest'
import { client } from '@/lib/prisma'
import { listChatRooms } from '@/server/conversations/inbox'
import { uid, seedDomain, seedCustomer, seedRoom, seedUser, seedLead, cleanup } from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

describe('inbox list (real PostgreSQL)', () => {
  afterEach(async () => {
    await cleanup()
  })

  it('returns each room with its newest message, without loading the rest', async () => {
    const domain = await seedDomain()
    const customer = await seedCustomer({ domainId: domain.id, name: 'Sana' })
    const busy = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE' })
    const quiet = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    const t = Date.now()
    await client.chatMessage.createMany({
      data: [
        { chatRoomId: busy.id, message: 'first', createdAt: new Date(t - 3000) },
        { chatRoomId: busy.id, message: 'newest', createdAt: new Date(t - 1000) },
        { chatRoomId: busy.id, message: 'middle', createdAt: new Date(t - 2000) },
      ],
    })

    const page = await listChatRooms({ domainId: domain.id })
    const byId = new Map(page.items.map((r) => [r.id, r]))
    expect(byId.get(busy.id)?.latestMessage).toBe('newest')
    expect(byId.get(quiet.id)?.latestMessage).toBeNull()
  })

  it('pages by activity with a stable cursor and filters by status and phone', async () => {
    const domain = await seedDomain()
    const other = await seedDomain()
    const customer = await seedCustomer({ domainId: domain.id, phone: '923001234567' })
    const base = Date.now()
    const ids: string[] = []
    for (let i = 0; i < 5; i++) {
      const r = await seedRoom({
        id: uid(),
        domainId: domain.id,
        customerId: customer.id,
        status: i % 2 ? 'CLOSED' : 'LIVE',
        lastActivityAt: new Date(base - i * 60_000),
      })
      ids.push(r.id)
    }
    const stranger = await seedCustomer({ domainId: other.id, phone: '923001234567' })
    await seedRoom({ id: uid(), domainId: other.id, customerId: stranger.id, status: 'LIVE' })

    const first = await listChatRooms({ domainId: domain.id, limit: 2 })
    expect(first.items.map((r) => r.id)).toEqual(ids.slice(0, 2))
    expect(first.nextCursor).toBeTruthy()
    const second = await listChatRooms({ domainId: domain.id, limit: 2, cursor: first.nextCursor! })
    expect(second.items.map((r) => r.id)).toEqual(ids.slice(2, 4))

    const live = await listChatRooms({ domainId: domain.id, status: 'LIVE' })
    expect(live.items.every((r) => r.status === 'LIVE')).toBe(true)
    expect(live.items).toHaveLength(3)

    const byPhone = await listChatRooms({ domainId: domain.id, search: '1234567' })
    expect(byPhone.items).toHaveLength(5)

    // A malformed cursor is ignored, not a 500.
    const junk = await listChatRooms({ domainId: domain.id, cursor: 'not-a-cursor' })
    expect(junk.items).toHaveLength(5)
  })

  it('tells the row its channel, unread buyer messages, lead stage and agent', async () => {
    const domain = await seedDomain()
    const agent = await seedUser({ fullname: 'Asma Tariq' })
    const customer = await seedCustomer({ domainId: domain.id, name: 'Sana' })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE' })
    await client.chatRoom.update({ where: { id: room.id }, data: { channel: 'WHATSAPP', assignedToUserId: agent.id } })
    await seedLead({ domainId: domain.id, customerId: customer.id, roomId: room.id, status: 'NEGOTIATION' })
    await client.chatMessage.createMany({
      data: [
        { chatRoomId: room.id, message: 'read already', senderType: 'VISITOR', seen: true },
        { chatRoomId: room.id, message: 'new one', senderType: 'VISITOR', seen: false },
        { chatRoomId: room.id, message: 'another', senderType: 'VISITOR', seen: false },
        { chatRoomId: room.id, message: 'our reply', senderType: 'AGENT', seen: false },
      ],
    })
    const quiet = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })

    const byId = new Map((await listChatRooms({ domainId: domain.id })).items.map((r) => [r.id, r]))
    expect(byId.get(room.id)).toMatchObject({ channel: 'WHATSAPP', unread: 2, leadStatus: 'NEGOTIATION', assigneeName: 'Asma Tariq' })
    expect(byId.get(quiet.id)).toMatchObject({ channel: 'WIDGET', unread: 0, leadStatus: null, assigneeName: null })
  })
})
