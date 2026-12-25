import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { resetEnvCacheForTests } from '@/env'
import { runUnitMatching } from '@/server/unit-matches'
import { renderNotification } from '@/server/communications/notification-content'
import { onDismissUnitMatch, onListUnitMatches, onSendUnitMatch } from '@/actions/unit-matches'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, seedLead, seedProject, cleanup } from './seed'

const CR = 10_000_000
const DAY = 86_400_000

async function team() {
  const domain = await seedDomain({ name: 'Match Realty' })
  const owner = await seedUser({ email: `${uid()}@example.com` })
  const agent = await seedUser({ email: `${uid()}@example.com`, fullname: 'Asma Tariq' })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
  const as = (u: { clerkId: string }) => vi.mocked(currentUser).mockResolvedValue({ id: u.clerkId } as never)
  as(owner)
  const heights = await seedProject({ domainId: domain.id, name: 'Skyline Heights' })
  const gardens = await seedProject({ domainId: domain.id, name: 'Emerald Gardens' })
  return { domain, owner, agent, as, heights, gardens }
}

async function buyer(
  domainId: string,
  opts: { name: string; projectId?: string | null; budget?: string; wants?: string; status?: 'NEW' | 'LOST' | 'CONVERTED'; email?: string | null; optedOut?: boolean; agentId?: string }
) {
  const customer = await seedCustomer({ domainId, name: opts.name, email: opts.email === null ? undefined : opts.email ?? `${uid()}@example.com` })
  if (opts.optedOut) await client.customer.update({ where: { id: customer.id }, data: { optedOutAt: new Date() } })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'BOT' })
  if (opts.budget || opts.wants) {
    await client.leadQualification.create({ data: { roomId: room.id, domainId, budget: opts.budget ?? null, propertyType: opts.wants ?? null } })
  }
  const lead = await seedLead({ domainId, customerId: customer.id, roomId: room.id, projectId: opts.projectId ?? null, status: opts.status ?? 'NEW', assignedToUserId: opts.agentId ?? null })
  return { customer, room, lead }
}

const unitIn = (domainId: string, projectId: string, extra: Record<string, unknown> = {}) =>
  client.propertyUnit.create({
    data: { domainId, projectId, code: `A-${uid().slice(0, 4)}`, kind: 'Apartment', bedrooms: 2, price: BigInt(2.25 * CR), ...extra },
  })

describe('Unit match alerts (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetEnvCacheForTests()
  })
  afterEach(async () => {
    await cleanup()
  })

  it('flags units in the database when added, repriced lower or back on sale', async () => {
    const { domain, heights } = await team()
    const unit = await unitIn(domain.id, heights.id)
    expect(unit.matchReason).toBe('NEW_UNIT')
    const sold = await unitIn(domain.id, heights.id, { status: 'SOLD' })
    expect(sold.matchReason).toBeNull()

    await client.propertyUnit.update({ where: { id: sold.id }, data: { status: 'AVAILABLE' } })
    expect((await client.propertyUnit.findUniqueOrThrow({ where: { id: sold.id } })).matchReason).toBe('AVAILABLE_AGAIN')

    await client.propertyUnit.update({ where: { id: unit.id }, data: { matchReason: null } })
    await client.propertyUnit.update({ where: { id: unit.id }, data: { price: BigInt(2 * CR) } })
    expect((await client.propertyUnit.findUniqueOrThrow({ where: { id: unit.id } })).matchReason).toBe('PRICE_DROP')
  })

  it('matches waiting buyers by project, budget and type, once', async () => {
    const { domain, heights, gardens } = await team()
    const fits = await buyer(domain.id, { name: 'Ayesha', projectId: heights.id, budget: '1 to 3 crore', wants: '2 bed apartment' })
    const lost = await buyer(domain.id, { name: 'Bilal', projectId: heights.id, status: 'LOST' })
    const anyProject = await buyer(domain.id, { name: 'Sana', budget: '2 to 3 crore' })
    await buyer(domain.id, { name: 'Too cheap', budget: 'Under 1 crore' })
    await buyer(domain.id, { name: 'Other project', projectId: gardens.id, budget: '1 to 3 crore' })
    await buyer(domain.id, { name: 'Wants a plot', projectId: heights.id, wants: '10 marla plot' })
    await buyer(domain.id, { name: 'Unknown', wants: 'apartment' })
    await buyer(domain.id, { name: 'Bought', projectId: heights.id, status: 'CONVERTED' })
    await buyer(domain.id, { name: 'Said stop', projectId: heights.id, optedOut: true })

    const unit = await unitIn(domain.id, heights.id)
    await expect(runUnitMatching()).resolves.toMatchObject({ units: 1, matches: 3 })
    const matches = await client.unitMatch.findMany({ where: { unitId: unit.id }, orderBy: { score: 'desc' } })
    expect(matches.map((m) => m.leadId)).toEqual([fits.lead.id, expect.any(String), expect.any(String)])
    expect(new Set(matches.map((m) => m.leadId))).toEqual(new Set([fits.lead.id, lost.lead.id, anyProject.lead.id]))
    expect(matches[0]).toMatchObject({ reason: 'NEW_UNIT', status: 'OPEN' })
    expect((await client.propertyUnit.findUniqueOrThrow({ where: { id: unit.id } })).matchReason).toBeNull()

    // Nothing new to do next run; a price drop refreshes the open matches.
    await expect(runUnitMatching()).resolves.toMatchObject({ units: 0, matches: 0 })
    await client.propertyUnit.update({ where: { id: unit.id }, data: { price: BigInt(2 * CR) } })
    await expect(runUnitMatching()).resolves.toMatchObject({ units: 1, matches: 0 })
    expect(await client.unitMatch.findFirstOrThrow({ where: { unitId: unit.id, leadId: fits.lead.id } })).toMatchObject({ reason: 'PRICE_DROP', price: BigInt(2 * CR) })
  })

  it('waits for a hold to run out before matching', async () => {
    const { domain, heights } = await team()
    await buyer(domain.id, { name: 'Ayesha', projectId: heights.id })
    const now = new Date()
    const unit = await unitIn(domain.id, heights.id, { status: 'ON_HOLD', heldUntil: new Date(now.getTime() + 2 * DAY) })
    await expect(runUnitMatching(now)).resolves.toMatchObject({ units: 0 })
    await expect(runUnitMatching(new Date(now.getTime() + 3 * DAY))).resolves.toMatchObject({ units: 1, matches: 1 })
    expect(await client.unitMatch.count({ where: { unitId: unit.id } })).toBe(1)
  })

  it('sends a match once, renders the message, and says nothing if the unit sells first', async () => {
    const { domain, heights } = await team()
    const b = await buyer(domain.id, { name: 'Ayesha Malik', projectId: heights.id, email: 'ayesha@example.com' })
    const unit = await unitIn(domain.id, heights.id, { code: 'B-704', size: '1,250 sq ft' })
    await runUnitMatching()

    const list = await onListUnitMatches(domain.id)
    expect(list.ok && list.data).toEqual([
      expect.objectContaining({
        unit: expect.objectContaining({ id: unit.id, project: 'Skyline Heights', reason: 'NEW_UNIT' }),
        buyers: [expect.objectContaining({ leadId: b.lead.id, name: 'Ayesha Malik', status: 'OPEN' })],
      }),
    ])
    const matchId = (list as any).data[0].buyers[0].matchId as string

    await expect(onSendUnitMatch(domain.id, matchId)).resolves.toMatchObject({ ok: true, data: { channel: 'EMAIL' } })
    await expect(onSendUnitMatch(domain.id, matchId)).resolves.toMatchObject({ ok: false, error: 'MATCH_ALREADY_HANDLED' })
    const delivery = await client.communicationDelivery.findFirstOrThrow({ where: { domainId: domain.id, eventType: 'UNIT_MATCH' } })
    expect(delivery).toMatchObject({ channel: 'EMAIL', recipient: 'ayesha@example.com', leadId: b.lead.id })
    expect(await client.leadActivity.count({ where: { leadId: b.lead.id, type: 'UNIT_MATCH_SENT' } })).toBe(1)

    const rendered = await renderNotification(delivery)
    expect(rendered?.channel).toBe('EMAIL')
    const email = (rendered as any).content
    expect(email.subject).toContain('B-704')
    expect(email.html).toContain('Skyline Heights')
    expect(email.html).toContain('2.25 crore')

    await client.propertyUnit.update({ where: { id: unit.id }, data: { status: 'SOLD' } })
    await expect(renderNotification(delivery)).resolves.toBeNull()
    await expect(onListUnitMatches(domain.id, 'sent')).resolves.toMatchObject({ ok: true, data: [] })
  })

  it("lets agents work their own buyers and unassigned ones, not a colleague's", async () => {
    const { domain, owner, agent, as, heights } = await team()
    const mine = await buyer(domain.id, { name: 'Mine', projectId: heights.id, agentId: agent.id })
    const theirs = await buyer(domain.id, { name: 'Theirs', projectId: heights.id, agentId: owner.id })
    const nobody = await buyer(domain.id, { name: 'Nobody', projectId: heights.id, email: null })
    await unitIn(domain.id, heights.id)
    await runUnitMatching()
    const byLead = async (leadId: string) => (await client.unitMatch.findFirstOrThrow({ where: { leadId } })).id

    as(agent)
    const list = await onListUnitMatches(domain.id)
    expect((list as any).data[0].buyers.map((b: any) => b.name).sort()).toEqual(['Mine', 'Nobody'])
    await expect(onSendUnitMatch(domain.id, await byLead(theirs.lead.id))).resolves.toMatchObject({ ok: false, error: 'MATCH_NOT_YOURS' })
    await expect(onSendUnitMatch(domain.id, await byLead(nobody.lead.id))).resolves.toMatchObject({ ok: false, error: 'MATCH_NO_CONTACT' })
    await expect(onDismissUnitMatch(domain.id, await byLead(nobody.lead.id))).resolves.toMatchObject({ ok: true })
    await expect(onSendUnitMatch(domain.id, await byLead(mine.lead.id))).resolves.toMatchObject({ ok: true })
  })
})
