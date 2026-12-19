import { describe, it, expect, afterEach } from 'vitest'
import { client } from '@/lib/prisma'
import { loadConversationLeadPanel } from '@/server/conversations/lead-panel'
import { uid, seedDomain, seedCustomer, seedRoom, seedLead, seedUser, seedProject, cleanup } from './seed'

const NOW = new Date('2026-12-19T09:00:00Z')

describe('inbox lead panel (real PostgreSQL)', () => {
  afterEach(cleanup)

  it("gathers the buyer's stage, next follow-up, units, plans and other chats", async () => {
    const domain = await seedDomain()
    const owner = await seedUser({ fullname: 'Hameed Khan' })
    const customer = await seedCustomer({ domainId: domain.id, name: 'Bilal Ahmed', phone: '+923001234567' })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE' })
    const older = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'CLOSED' })
    await client.chatRoom.update({ where: { id: older.id }, data: { channel: 'WHATSAPP' } })
    const lead = await seedLead({ domainId: domain.id, customerId: customer.id, roomId: room.id, status: 'NEGOTIATION', assignedToUserId: owner.id })
    const project = await seedProject({ domainId: domain.id, name: 'Skyline Heights' })

    const followUp = (title: string, dueAt: string, status: 'PENDING' | 'COMPLETED' = 'PENDING') =>
      client.leadFollowUp.create({ data: { domainId: domain.id, leadId: lead.id, assignedToUserId: owner.id, title, dueAt: new Date(dueAt), status } })
    await followUp('Later call', '2026-12-22T09:00:00Z')
    await followUp('Call about pricing', '2026-12-19T12:00:00Z')
    await followUp('Done already', '2026-12-18T09:00:00Z', 'COMPLETED')

    const unit = (code: string, data: Record<string, unknown>) =>
      client.propertyUnit.create({ data: { domainId: domain.id, projectId: project.id, code, price: BigInt(1), ...data } })
    await unit('B-701', { status: 'ON_HOLD', heldForLeadId: lead.id, heldUntil: new Date('2026-12-23T09:00:00Z') })
    await unit('B-702', { status: 'ON_HOLD', heldForLeadId: lead.id, heldUntil: new Date('2026-12-18T09:00:00Z') }) // hold expired
    await unit('B-801', { status: 'SOLD', soldToLeadId: lead.id, soldAt: NOW })

    await client.paymentPlan.create({
      data: { domainId: domain.id, leadId: lead.id, token: uid(), title: 'B-701 plan', totalPrice: BigInt(25_000_000), installments: [], viewCount: 2, lastViewedAt: NOW },
    })

    // Another tenant's data never shows.
    const other = await seedDomain()
    const stranger = await seedCustomer({ domainId: other.id, name: 'Someone else' })
    await seedRoom({ id: uid(), domainId: other.id, customerId: stranger.id, status: 'LIVE' })

    const panel = await loadConversationLeadPanel(room.id, domain.id, NOW)
    expect(panel?.customer).toMatchObject({ id: customer.id, name: 'Bilal Ahmed', phone: '+923001234567' })
    expect(panel?.lead).toMatchObject({ id: lead.id, status: 'NEGOTIATION', ownerName: 'Hameed Khan' })
    expect(panel?.nextFollowUp?.title).toBe('Call about pricing')
    expect(panel?.openFollowUps).toBe(2)
    expect(panel?.units.map((u) => [u.code, u.state])).toEqual([
      ['B-801', 'BOUGHT'],
      ['B-701', 'HELD'],
    ])
    expect(panel?.plans).toEqual([expect.objectContaining({ title: 'B-701 plan', viewCount: 2 })])
    expect(panel?.otherConversations).toEqual([expect.objectContaining({ id: older.id, channel: 'WHATSAPP', status: 'CLOSED' })])

    // A room from another website is not found through this one.
    expect(await loadConversationLeadPanel(room.id, other.id, NOW)).toBeNull()
  })

  it('works for a conversation that is not a lead yet', async () => {
    const domain = await seedDomain()
    const customer = await seedCustomer({ domainId: domain.id, name: 'Visitor' })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    const panel = await loadConversationLeadPanel(room.id, domain.id, NOW)
    expect(panel).toMatchObject({ lead: null, nextFollowUp: null, openFollowUps: 0, units: [], plans: [], otherConversations: [] })
  })
})
