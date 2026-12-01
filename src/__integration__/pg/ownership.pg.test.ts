import { describe, it, expect, afterEach } from 'vitest'
import { client } from '@/lib/prisma'
import {
  takeOverConversation,
  returnConversationToBot,
  closeConversation,
  RoomClosedError,
  NotConversationOwnerError,
  TakeoverConflictError,
} from '@/server/conversation-ownership'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, cleanup, getRoom } from './seed'

async function seedAgent(domainId: string, role: 'OWNER' | 'AGENT' = 'AGENT') {
  const user = await seedUser({ fullname: 'Test Agent' })
  await seedDomainMember({ domainId, userId: user.id, role })
  return user
}

async function seedLiveRoom(domainId: string, assignedToUserId: string) {
  const customer = await seedCustomer({ domainId })
  const room = await seedRoom({
    id: uid(),
    domainId,
    customerId: customer.id,
    status: 'LIVE',
    assignedToUserId,
  })
  return room
}

describe('ownership transitions (real PostgreSQL)', () => {
  afterEach(async () => { await cleanup() })

  it('the owning agent can return the conversation to BOT', async () => {
    const domain = await seedDomain()
    const owner = await seedAgent(domain.id)
    const room = await seedLiveRoom(domain.id, owner.id)

    const result = await returnConversationToBot(room.id, domain.id, owner.id, 'AGENT')
    expect(result.status).toBe('BOT')

    const fresh = await getRoom(room.id)
    expect(fresh?.status).toBe('BOT')
    expect(fresh?.assignedToUserId).toBeNull()
  })

  it('a different AGENT cannot return another agent\'s conversation to BOT', async () => {
    const domain = await seedDomain()
    const owner = await seedAgent(domain.id)
    const other = await seedAgent(domain.id)
    const room = await seedLiveRoom(domain.id, owner.id)

    await expect(
      returnConversationToBot(room.id, domain.id, other.id, 'AGENT'),
    ).rejects.toBeInstanceOf(NotConversationOwnerError)

    const fresh = await getRoom(room.id)
    expect(fresh?.status).toBe('LIVE')
    expect(fresh?.assignedToUserId).toBe(owner.id)
  })

  it('an OWNER-role administrator can return another agent\'s conversation to BOT', async () => {
    const domain = await seedDomain()
    const owner = await seedAgent(domain.id)
    const admin = await seedAgent(domain.id, 'OWNER')
    const room = await seedLiveRoom(domain.id, owner.id)

    const result = await returnConversationToBot(room.id, domain.id, admin.id, 'OWNER')
    expect(result.status).toBe('BOT')

    const fresh = await getRoom(room.id)
    expect(fresh?.status).toBe('BOT')
    expect(fresh?.assignedToUserId).toBeNull()
  })

  it('any agent can return a WAITING_AGENT conversation to BOT', async () => {
    const domain = await seedDomain()
    const agent = await seedAgent(domain.id)
    const customer = await seedCustomer({ domainId: domain.id })
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'WAITING_AGENT',
    })

    const result = await returnConversationToBot(room.id, domain.id, agent.id, 'AGENT')
    expect(result.status).toBe('BOT')
    expect((await getRoom(room.id))?.status).toBe('BOT')
  })

  it('a closed conversation cannot be returned to BOT', async () => {
    const domain = await seedDomain()
    const agent = await seedAgent(domain.id)
    const customer = await seedCustomer({ domainId: domain.id })
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'CLOSED',
    })

    await expect(
      returnConversationToBot(room.id, domain.id, agent.id, 'AGENT'),
    ).rejects.toBeInstanceOf(RoomClosedError)
  })

  it('the owning agent can close the conversation', async () => {
    const domain = await seedDomain()
    const owner = await seedAgent(domain.id)
    const room = await seedLiveRoom(domain.id, owner.id)

    const result = await closeConversation(room.id, domain.id, owner.id, 'AGENT')
    expect(result.status).toBe('CLOSED')

    const fresh = await getRoom(room.id)
    expect(fresh?.status).toBe('CLOSED')
    expect(fresh?.assignedToUserId).toBeNull()
  })

  it('a different AGENT cannot close another agent\'s conversation', async () => {
    const domain = await seedDomain()
    const owner = await seedAgent(domain.id)
    const other = await seedAgent(domain.id)
    const room = await seedLiveRoom(domain.id, owner.id)

    await expect(
      closeConversation(room.id, domain.id, other.id, 'AGENT'),
    ).rejects.toBeInstanceOf(NotConversationOwnerError)

    const fresh = await getRoom(room.id)
    expect(fresh?.status).toBe('LIVE')
    expect(fresh?.assignedToUserId).toBe(owner.id)
  })

  it('an OWNER-role administrator can close another agent\'s conversation', async () => {
    const domain = await seedDomain()
    const owner = await seedAgent(domain.id)
    const admin = await seedAgent(domain.id, 'OWNER')
    const room = await seedLiveRoom(domain.id, owner.id)

    const result = await closeConversation(room.id, domain.id, admin.id, 'OWNER')
    expect(result.status).toBe('CLOSED')
    expect((await getRoom(room.id))?.status).toBe('CLOSED')
  })

  it('closing is idempotent and terminal for takeover', async () => {
    const domain = await seedDomain()
    const owner = await seedAgent(domain.id)
    const room = await seedLiveRoom(domain.id, owner.id)

    await closeConversation(room.id, domain.id, owner.id, 'AGENT')
    const again = await closeConversation(room.id, domain.id, owner.id, 'AGENT')
    expect(again.status).toBe('CLOSED')

    await expect(
      takeOverConversation(room.id, domain.id, owner.id),
    ).rejects.toBeInstanceOf(RoomClosedError)
  })

  it('ownership changes preserve the message history', async () => {
    const domain = await seedDomain()
    const agentA = await seedAgent(domain.id)
    const agentB = await seedAgent(domain.id)
    const customer = await seedCustomer({ domainId: domain.id })
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'BOT',
    })

    await client.chatMessage.create({
      data: { chatRoomId: room.id, message: 'Visitor hello', senderType: 'VISITOR' },
    })

    await takeOverConversation(room.id, domain.id, agentA.id)
    await client.chatMessage.create({
      data: {
        chatRoomId: room.id,
        message: 'Agent A reply',
        senderType: 'AGENT',
        senderUserId: agentA.id,
      },
    })

    // A second agent cannot steal it, so history cannot be attributed wrongly.
    await expect(
      takeOverConversation(room.id, domain.id, agentB.id),
    ).rejects.toBeInstanceOf(TakeoverConflictError)

    await returnConversationToBot(room.id, domain.id, agentA.id, 'AGENT')

    const messages = await client.chatMessage.findMany({
      where: { chatRoomId: room.id },
      orderBy: { createdAt: 'asc' },
    })
    expect(messages.map((m) => m.message)).toEqual(['Visitor hello', 'Agent A reply'])
  })

  it('concurrent return-to-BOT and close never leave an inconsistent owner', async () => {
    const domain = await seedDomain()
    const owner = await seedAgent(domain.id)
    const room = await seedLiveRoom(domain.id, owner.id)

    const results = await Promise.allSettled([
      returnConversationToBot(room.id, domain.id, owner.id, 'AGENT'),
      closeConversation(room.id, domain.id, owner.id, 'AGENT'),
    ])

    // One transition wins; the other observes the new state and fails cleanly.
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true)

    const fresh = await getRoom(room.id)
    expect(['BOT', 'CLOSED']).toContain(fresh?.status)
    expect(fresh?.assignedToUserId).toBeNull()
  })
})
