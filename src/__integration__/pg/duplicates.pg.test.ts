import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { resetEnvCacheForTests } from '@/env'
import { ensureLeadForRoomStandalone } from '@/server/leads'
import { listDuplicateGroups } from '@/server/duplicates'
import { listLeads } from '@/server/leads/list'
import { parseLeadFilters } from '@/lib/leads-list'
import { onGetLeadDuplicates, onListDuplicateGroups, onMergeLeads } from '@/actions/leads/duplicates'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, seedLead, cleanup } from './seed'

async function team() {
  const domain = await seedDomain({ name: 'Repeat Realty' })
  const owner = await seedUser({ email: `${uid()}@example.com` })
  const agent = await seedUser({ email: `${uid()}@example.com`, fullname: 'Danish Ali' })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
  const as = (u: { clerkId: string }) => vi.mocked(currentUser).mockResolvedValue({ id: u.clerkId } as never)
  as(owner)
  return { domain, owner, agent, as }
}

async function buyer(domainId: string, opts: { name?: string; phone?: string; email?: string; channel?: 'WIDGET' | 'WHATSAPP'; agentId?: string; lead?: boolean }) {
  const customer = await seedCustomer({ domainId, name: opts.name ?? 'Ali Khan', phone: opts.phone, email: opts.email })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'BOT' })
  if (opts.channel === 'WHATSAPP') await client.chatRoom.update({ where: { id: room.id }, data: { channel: 'WHATSAPP' } })
  const lead = opts.lead === false ? null : await seedLead({ domainId, customerId: customer.id, roomId: room.id, assignedToUserId: opts.agentId ?? null })
  return { customer, room, lead }
}

describe('Duplicate buyers (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetEnvCacheForTests()
  })
  afterEach(async () => {
    await cleanup()
  })

  it('keeps match keys in the database for every way a number is written', async () => {
    const { domain } = await team()
    const { customer } = await buyer(domain.id, { phone: '0300-1234567', email: ' Ali@Example.COM ', lead: false })
    expect(await client.customer.findUniqueOrThrow({ where: { id: customer.id } })).toMatchObject({
      phoneKey: '923001234567',
      emailKey: 'ali@example.com',
    })
    await client.customer.update({ where: { id: customer.id }, data: { phone: '+971 50 123 4567' } })
    expect((await client.customer.findUniqueOrThrow({ where: { id: customer.id } })).phoneKey).toBe('971501234567')
  })

  it('sends a repeat buyer to the agent who already has them, and notes it', async () => {
    const { domain, agent } = await team()
    const first = await buyer(domain.id, { phone: '0300-1234567', agentId: agent.id })
    const again = await buyer(domain.id, { phone: '+92 300 1234567', channel: 'WHATSAPP', lead: false })

    const lead = await ensureLeadForRoomStandalone(again.room.id)
    expect(lead?.assignedToUserId).toBe(agent.id)
    const found = await client.leadActivity.findFirstOrThrow({ where: { leadId: lead!.id, type: 'DUPLICATE_FOUND' } })
    expect(found.metadata).toMatchObject({ leadId: first.lead!.id, matchedBy: ['phone'], assignedToUserId: agent.id })

    const res = await onGetLeadDuplicates(lead!.id)
    expect(res).toMatchObject({ ok: true, data: { canMerge: true } })
    expect(res.ok && res.data.matches).toEqual([
      expect.objectContaining({ leadId: first.lead!.id, agent: { id: agent.id, fullname: 'Danish Ali' }, matchedBy: ['phone'] }),
    ])
  })

  it('leaves the new lead unassigned when the owner turned that off', async () => {
    const { domain, agent } = await team()
    await client.chatBot.upsert({ where: { domainId: domain.id }, create: { domainId: domain.id, repeatBuyerSameAgent: false }, update: { repeatBuyerSameAgent: false } })
    await buyer(domain.id, { email: 'ali@example.com', agentId: agent.id })
    const again = await buyer(domain.id, { email: 'ALI@example.com', lead: false })
    const lead = await ensureLeadForRoomStandalone(again.room.id)
    expect(lead?.assignedToUserId).toBeNull()
    expect(await client.leadActivity.count({ where: { leadId: lead!.id, type: 'DUPLICATE_FOUND' } })).toBe(1)
  })

  it('merges two buyers into one: chats, answers, follow-ups and contact details move', async () => {
    const { domain, owner, agent, as } = await team()
    const keep = await buyer(domain.id, { name: 'Ali Khan', phone: '03001234567', agentId: agent.id })
    const dup = await buyer(domain.id, { name: 'Ali', phone: '+923001234567', email: 'ali@example.com', channel: 'WHATSAPP' })
    await client.customerResponses.create({ data: { roomId: dup.room.id, customerId: dup.customer.id, stepKey: 'budget', question: 'Budget?', answered: '2 crore' } })
    await client.leadFollowUp.create({
      data: { domainId: domain.id, leadId: dup.lead!.id, assignedToUserId: owner.id, title: 'Call back', dueAt: new Date(Date.now() + 3600_000) },
    })

    // Agents see the warning but can't merge.
    as(agent)
    await expect(onMergeLeads(keep.lead!.id, dup.lead!.id)).resolves.toMatchObject({ ok: false })
    as(owner)
    await expect(onMergeLeads(keep.lead!.id, dup.lead!.id)).resolves.toMatchObject({ ok: true, data: { keepLeadId: keep.lead!.id, customerId: keep.customer.id } })

    expect(await client.lead.findUniqueOrThrow({ where: { id: dup.lead!.id } })).toMatchObject({
      status: 'LOST',
      lostReason: 'Duplicate',
      mergedIntoLeadId: keep.lead!.id,
      customerId: keep.customer.id,
    })
    expect(await client.lead.findUniqueOrThrow({ where: { id: keep.lead!.id } })).toMatchObject({ assignedToUserId: agent.id })
    expect((await client.chatRoom.findUniqueOrThrow({ where: { id: dup.room.id } })).customerId).toBe(keep.customer.id)
    expect(await client.customerResponses.count({ where: { customerId: keep.customer.id } })).toBe(1)
    expect(await client.leadFollowUp.count({ where: { leadId: keep.lead!.id, status: 'PENDING' } })).toBe(1)
    expect(await client.customer.findUniqueOrThrow({ where: { id: keep.customer.id } })).toMatchObject({ name: 'Ali Khan', email: 'ali@example.com' })
    expect(await client.customer.findUniqueOrThrow({ where: { id: dup.customer.id } })).toMatchObject({
      mergedIntoCustomerId: keep.customer.id,
      phone: null,
      email: null,
      phoneKey: null,
    })

    // Gone from the leads list and the duplicates; merging again is refused.
    const page = await listLeads(domain.id, owner.id, parseLeadFilters({}))
    expect(page.rows.map((r) => r.id)).toEqual([keep.lead!.id])
    await expect(onGetLeadDuplicates(keep.lead!.id)).resolves.toMatchObject({ ok: true, data: { matches: [] } })
    await expect(onMergeLeads(keep.lead!.id, dup.lead!.id)).resolves.toMatchObject({ ok: false, error: 'LEAD_ALREADY_MERGED' })
  })

  it('never closes the lead that bought in favour of one that did not', async () => {
    const { domain } = await team()
    const sold = await buyer(domain.id, { phone: '03001234567' })
    await client.lead.update({ where: { id: sold.lead!.id }, data: { status: 'CONVERTED' } })
    const other = await buyer(domain.id, { phone: '03001234567' })
    await expect(onMergeLeads(other.lead!.id, sold.lead!.id)).resolves.toMatchObject({ ok: false, error: 'LEAD_MERGE_KEEP_CONVERTED' })
    await expect(onMergeLeads(sold.lead!.id, other.lead!.id)).resolves.toMatchObject({ ok: true })
  })

  it('groups leads that share a phone or email, transitively, for the owner', async () => {
    const { domain, agent, as } = await team()
    const a = await buyer(domain.id, { phone: '03001234567' })
    const b = await buyer(domain.id, { phone: '+92 300 1234567', email: 'ali@example.com' })
    const c = await buyer(domain.id, { email: 'Ali@Example.com' })
    await buyer(domain.id, { phone: '03211234567' })

    const groups = await listDuplicateGroups(domain.id)
    expect(groups).toHaveLength(1)
    expect(groups[0].leads.map((l) => l.leadId)).toEqual([a.lead!.id, b.lead!.id, c.lead!.id])
    expect(groups[0].leads[2].matchedBy).toEqual(['email'])

    as(agent)
    await expect(onListDuplicateGroups(domain.id)).resolves.toMatchObject({ ok: false })
  })
})
