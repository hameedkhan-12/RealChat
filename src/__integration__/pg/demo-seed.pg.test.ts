import { describe, it, expect, afterEach } from 'vitest'
import { client } from '@/lib/prisma'
import { DEMO_DOMAIN_NAME } from '@/lib/demo-seed'
import { seedDemo } from '@/server/demo-seed'
import { seedDomain, seedDomainMember, seedUser, cleanup } from './seed'

const created: string[] = []

describe('npm run demo (real PostgreSQL)', () => {
  afterEach(async () => {
    for (const id of created.splice(0)) await client.domain.deleteMany({ where: { id } })
    await cleanup()
  })

  it('adds the sample website to the owner, leaves their other websites alone and is safe to re-run', async () => {
    const owner = await seedUser({ fullname: 'Demo Owner' })
    const own = await seedDomain({ name: 'my-agency.pk' })
    await seedDomainMember({ domainId: own.id, userId: owner.id, role: 'OWNER' })
    const ownWorkspace = (await client.domain.findUniqueOrThrow({ where: { id: own.id } })).workspaceId
    await client.workspaceMember.create({ data: { workspaceId: ownWorkspace, userId: owner.id, role: 'OWNER' } })

    const first = await seedDemo(owner, { now: new Date('2026-12-20T09:00:00Z') })
    expect(first.created).toBe(true)
    created.push(first.domainId)
    if (!first.created) return

    const demo = await client.domain.findUniqueOrThrow({ where: { id: first.domainId }, include: { members: true, chatBot: true } })
    expect(demo).toMatchObject({ name: DEMO_DOMAIN_NAME, timezone: 'Asia/Karachi', workspaceId: ownWorkspace })
    expect(demo.members).toEqual([expect.objectContaining({ userId: owner.id, role: 'OWNER' })])
    expect(demo.chatBot).not.toBeNull()

    const where = { domainId: first.domainId }
    const [leads, rooms, units, bookings, plans, held, sold] = await Promise.all([
      client.lead.count({ where }),
      client.chatRoom.count({ where }),
      client.propertyUnit.count({ where }),
      client.booking.count({ where }),
      client.paymentPlan.count({ where }),
      client.propertyUnit.count({ where: { ...where, status: 'ON_HOLD', heldForLeadId: { not: null } } }),
      client.propertyUnit.count({ where: { ...where, status: 'SOLD', soldToLeadId: { not: null } } }),
    ])
    expect({ leads, rooms, units, bookings, plans }).toEqual({
      leads: first.counts.leads,
      rooms: first.counts.conversations,
      units: first.counts.units,
      bookings: first.counts.visits,
      plans: 1,
    })
    expect(held).toBeGreaterThan(0)
    expect(sold).toBeGreaterThan(0)

    const again = await seedDemo(owner)
    expect(again).toEqual({ created: false, domainId: first.domainId })

    const reset = await seedDemo(owner, { reset: true })
    expect(reset.created).toBe(true)
    created.push(reset.domainId)
    expect(reset.domainId).not.toBe(first.domainId)
    expect(await client.domain.count({ where: { id: first.domainId } })).toBe(0)
    expect(await client.domain.count({ where: { name: DEMO_DOMAIN_NAME, members: { some: { userId: owner.id } } } })).toBe(1)
    expect(await client.domain.count({ where: { id: own.id } })).toBe(1)
  })

  it('starts a trial workspace for a user who has none yet', async () => {
    const owner = await seedUser({ fullname: 'New Person' })
    const result = await seedDemo(owner)
    created.push(result.domainId)
    const domain = await client.domain.findUniqueOrThrow({ where: { id: result.domainId }, include: { workspace: true } })
    expect(domain.workspace.plan).toBe('TRIAL')
    await client.workspace.deleteMany({ where: { id: domain.workspaceId } })
  })
})
