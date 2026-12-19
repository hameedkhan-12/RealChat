import { describe, it, expect, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import {
  onCreateUnit,
  onDeleteUnit,
  onGetAvailableUnits,
  onGetUnits,
  onImportUnits,
  onSearchLeadsForUnit,
  onSetUnitStatus,
  onUpdateUnit,
} from '@/actions/units'
import { onGetRealEstateProjects } from '@/actions/projects'
import { runAgentTool, type AgentContext } from '@/server/agent/tools'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, seedLead, seedProject, cleanup } from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

const as = (user: { clerkId: string }) => vi.mocked(currentUser).mockResolvedValue({ id: user.clerkId } as any)
const json = (content: string) => JSON.parse(content) as Record<string, any>
const ok = <T,>(res: { ok: true; data: T } | { ok: false; error: string }): T => {
  if (!res.ok) throw new Error(res.error)
  return res.data
}

const PRICE_LIST = [
  'Unit,Type,Beds,Size,Floor,Tower,Price,Status,Features',
  'B-701,Apartment,2,"1,250 sq ft",7th,Tower B,2.5 crore,available,"Corner, park facing"',
  'B-702,Apartment,3,"1,650 sq ft",7th,Tower B,"32,000,000",available,',
  'B-703,Apartment,2,"1,200 sq ft",7th,Tower B,2.4 crore,sold,',
  'B-704,Penthouse,4,"3,000 sq ft",20th,Tower B,9 crore,available,Roof terrace',
].join('\n')

async function setup() {
  const domain = await seedDomain({ name: 'Skyline Realty' })
  const owner = await seedUser({ fullname: 'Owner' })
  const agent = await seedUser({ fullname: 'Agent' })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
  const project = await seedProject({ domainId: domain.id, name: 'Skyline Heights', aliases: ['skyline'] })
  as(owner)
  return { domain, owner, agent, project }
}

async function leadIn(domainId: string, status: 'QUALIFIED' | 'NEGOTIATION' = 'QUALIFIED', name = 'Ali Raza') {
  const customer = await seedCustomer({ domainId, name, phone: '03001234567' })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'CLOSED' })
  return seedLead({ domainId, customerId: customer.id, roomId: room.id, status })
}

const unitId = async (projectId: string, code: string) => (await client.propertyUnit.findFirstOrThrow({ where: { projectId, code } })).id

describe('unit inventory (real PostgreSQL)', () => {
  afterEach(async () => {
    vi.clearAllMocks()
    await cleanup()
  })

  it('imports a price list (preview first, then all rows), updates by code and reports bad rows', async () => {
    const { project } = await setup()
    const preview = ok(await onImportUnits(project.id, PRICE_LIST, false))
    expect(preview).toMatchObject({ total: 4, created: 4, updated: 0, errors: [], committed: false })
    expect(await client.propertyUnit.count({ where: { projectId: project.id } })).toBe(0)

    expect(ok(await onImportUnits(project.id, PRICE_LIST, true))).toMatchObject({ created: 4, committed: true })
    const listed = ok(await onGetUnits(project.id))
    expect(listed.counts).toEqual({ AVAILABLE: 3, ON_HOLD: 0, SOLD: 1 })
    expect(listed.units.find((u) => u.code === 'B-701')).toMatchObject({ kind: 'Apartment', bedrooms: 2, price: 25_000_000, block: 'Tower B', features: 'Corner, park facing' })

    const again = ok(await onImportUnits(project.id, 'code,price\nB-701,2.6 crore\nB-701,1\nX-1,cheap\n,5 lakh', true))
    expect(again.committed).toBe(false)
    expect(again.errors.map((e) => e.row)).toEqual([3, 4, 5])
    expect(ok(await onImportUnits(project.id, 'code,price\nB-701,2.6 crore', true))).toMatchObject({ created: 0, updated: 1, committed: true })
    expect((await client.propertyUnit.findFirstOrThrow({ where: { projectId: project.id, code: 'B-701' } })).price).toBe(BigInt(26_000_000))
    expect(ok(await onImportUnits(project.id, 'name,price\nA,1', false)).errors[0]!.message).toBe('Missing column: code.')
  })

  it('adds and edits single units; codes are unique per project; only owners change the list', async () => {
    const { project, agent } = await setup()
    const created = ok(await onCreateUnit(project.id, { code: 'A-1', kind: 'Apartment', bedrooms: 2, price: '90 lakh' }))
    expect(await onCreateUnit(project.id, { code: 'A-1', kind: 'Shop', price: 1_000_000 })).toMatchObject({ ok: false, error: 'UNIT_CODE_TAKEN' })
    expect(await onCreateUnit(project.id, { code: 'A-2', kind: 'Shop', price: 'soon' })).toMatchObject({ ok: false })
    expect(await onCreateUnit(project.id, { code: 'A-2', kind: 'Shop', price: 1_000_000, floorPlanUrl: 'http://x.example/plan.png' })).toMatchObject({ ok: false })
    ok(await onUpdateUnit(created.id, { code: 'A-1', kind: 'Apartment', bedrooms: 3, price: '1.1 crore', size: '1,400 sq ft' }))
    expect(await client.propertyUnit.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ bedrooms: 3, price: BigInt(11_000_000), size: '1,400 sq ft' })

    as(agent)
    expect(ok(await onGetUnits(project.id)).canManage).toBe(false)
    expect(await onCreateUnit(project.id, { code: 'A-9', kind: 'Apartment', price: 1_000_000 })).toMatchObject({ ok: false, error: 'FORBIDDEN' })
    expect(await onUpdateUnit(created.id, { code: 'A-1', kind: 'Apartment', price: 1 })).toMatchObject({ ok: false, error: 'FORBIDDEN' })
    expect(await onDeleteUnit(created.id)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
    expect(await onImportUnits(project.id, PRICE_LIST, true)).toMatchObject({ ok: false, error: 'FORBIDDEN' })

    const stranger = await seedUser()
    as(stranger)
    expect(await onGetUnits(project.id)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
    expect(await onSetUnitStatus(created.id, { status: 'SOLD' })).toMatchObject({ ok: false, error: 'FORBIDDEN' })
  })

  it('holds a unit once (two people at the same time cannot both get it), lets the hold run out, and sells to a lead', async () => {
    const { domain, project, agent } = await setup()
    ok(await onImportUnits(project.id, PRICE_LIST, true))
    const b701 = await unitId(project.id, 'B-701')
    const ali = await leadIn(domain.id, 'NEGOTIATION')
    const sana = await leadIn(domain.id, 'QUALIFIED', 'Sana Khan')

    as(agent)
    const [first, second] = await Promise.all([
      onSetUnitStatus(b701, { status: 'ON_HOLD', leadId: ali.id, days: 3 }),
      onSetUnitStatus(b701, { status: 'ON_HOLD', leadId: sana.id, days: 3 }),
    ])
    expect([first.ok, second.ok].sort()).toEqual([false, true])
    expect([first, second].find((r) => !r.ok)).toMatchObject({ error: 'UNIT_NOT_AVAILABLE' })
    const holder = (await client.propertyUnit.findUniqueOrThrow({ where: { id: b701 } })).heldForLeadId!
    expect(await client.leadActivity.count({ where: { leadId: holder, type: 'UNIT_HELD' } })).toBe(1)

    // The other buyer's lead cannot take it while the hold lasts...
    const other = holder === ali.id ? sana : ali
    expect(await onSetUnitStatus(b701, { status: 'SOLD', leadId: other.id })).toMatchObject({ ok: false, error: 'UNIT_NOT_AVAILABLE' })
    // ...but once it has run out the unit is available again, without any job.
    await client.propertyUnit.update({ where: { id: b701 }, data: { heldUntil: new Date(Date.now() - 1000) } })
    expect(ok(await onGetUnits(project.id)).units.find((u) => u.id === b701)!.status).toBe('AVAILABLE')

    // Selling to a lead in Negotiation marks the lead won.
    const sold = ok(await onSetUnitStatus(b701, { status: 'SOLD', leadId: ali.id }))
    expect(sold).toEqual({ status: 'SOLD', leadWon: true })
    expect(await client.lead.findUniqueOrThrow({ where: { id: ali.id } })).toMatchObject({ status: 'CONVERTED' })
    expect(await client.leadActivity.findFirst({ where: { leadId: ali.id, type: 'UNIT_SOLD' } })).toMatchObject({ metadata: { unit: '2-bed Apartment B-701, Tower B, 7th floor', price: 25_000_000 } })
    expect(await client.leadConversionEvent.count({ where: { leadId: ali.id, eventType: 'LEAD_CONVERTED' } })).toBe(1)

    // Released by mistake: back to available, and the buyer search finds open leads first for this project.
    ok(await onSetUnitStatus(b701, { status: 'AVAILABLE' }))
    expect(await client.propertyUnit.findUniqueOrThrow({ where: { id: b701 } })).toMatchObject({ status: 'AVAILABLE', soldToLeadId: null, soldAt: null })
    const found = ok(await onSearchLeadsForUnit(project.id, 'sana'))
    expect(found.leads.map((l) => l.name)).toEqual(['Sana Khan'])

    const forPlan = ok(await onGetAvailableUnits(project.id))
    expect(forPlan.units.map((u) => u.code)).toEqual(['B-701', 'B-702', 'B-704'])
  })

  it('lets the AI offer only available units, by budget and bedrooms, in active public projects of this company', async () => {
    const { domain, project, owner } = await setup()
    ok(await onImportUnits(project.id, PRICE_LIST, true))
    as(owner)
    ok(await onSetUnitStatus(await unitId(project.id, 'B-702'), { status: 'ON_HOLD', days: 2 }))
    const hidden = await seedProject({ domainId: domain.id, name: 'Secret Phase', isPublic: false })
    ok(await onImportUnits(hidden.id, 'code,price\nS-1,1 crore', true))
    const other = await seedDomain()
    const otherProject = await seedProject({ domainId: other.id, name: 'Rival Towers' })
    await client.propertyUnit.create({ data: { domainId: other.id, projectId: otherProject.id, code: 'R-1', price: BigInt(5_000_000) } })

    const customer = await seedCustomer({ domainId: domain.id })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT', lastActivityAt: new Date() })
    const ctx: AgentContext = { domainId: domain.id, roomId: room.id, channel: 'WHATSAPP', now: new Date() }

    const all = json((await runAgentTool(ctx, 'find_units', {})).content)
    expect(all.units.map((u: { unit: string }) => u.unit)).toEqual(['B-701', 'B-704'])
    expect(all.units[0]).toMatchObject({ project: 'Skyline Heights', bedrooms: 2, price: 'PKR 25,000,000 (2.5 crore)', floor: '7th' })

    const budget = json((await runAgentTool(ctx, 'find_units', { project: 'skyline', budgetMax: '3 crore', kind: 'apartments' })).content)
    expect(budget).toMatchObject({ totalMatching: 1, units: [{ unit: 'B-701' }] })
    expect(json((await runAgentTool(ctx, 'find_units', { bedrooms: 4 })).content).units.map((u: { unit: string }) => u.unit)).toEqual(['B-704'])
    expect(json((await runAgentTool(ctx, 'find_units', { project: 'Rival Towers' })).content)).toMatchObject({ error: 'PROJECT_NOT_FOUND' })

    const projects = json((await runAgentTool(ctx, 'list_projects', {})).content)
    expect(projects.projects).toEqual([expect.objectContaining({ name: 'Skyline Heights', unitsAvailable: 2, availableFrom: 'PKR 25,000,000 (2.5 crore)' })])

    // A company without a unit list is told not to claim units.
    const bare = await seedDomain()
    await seedProject({ domainId: bare.id, name: 'Plain Project' })
    const bareRoom = await seedRoom({ id: uid(), domainId: bare.id, customerId: (await seedCustomer({ domainId: bare.id })).id, status: 'BOT', lastActivityAt: new Date() })
    const none = json((await runAgentTool({ ...ctx, domainId: bare.id, roomId: bareRoom.id }, 'find_units', {})).content)
    expect(none).toMatchObject({ totalMatching: 0, units: [] })
    expect(none.note).toContain('no unit list')

    // The projects page shows the same counts.
    const page = ok(await onGetRealEstateProjects(domain.id)) as { projects: Array<{ name: string; units: unknown }> }
    expect(page.projects.find((p) => p.name === 'Skyline Heights')!.units).toEqual({ total: 4, available: 2, availableFrom: 25_000_000 })
  })
})
