import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { sendMail } from '@/lib/mail'
import { bookVisit } from '@/server/booking'
import { getPublicProject } from '@/server/project-approvals'
import { listLeads } from '@/server/leads/list'
import { parseLeadFilters } from '@/lib/leads-list'
import {
  onCreateProjectApproval,
  onDeleteProjectApproval,
  onGetProjectApprovals,
  onSetProjectPage,
  onUpdateProjectApproval,
} from '@/actions/project-approvals'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, seedLead, seedProject, cleanup } from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

/** A weekday at 11:00 UTC, two or more days ahead (default hours, UTC office). */
function weekdaySlot() {
  const d = new Date(Date.now() + 2 * 86_400_000)
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 11, 0))
}

async function team() {
  const domain = await seedDomain({ name: 'Lakeview Realty' })
  const owner = await seedUser({ fullname: 'Owner One' })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  const agent = await seedUser({ fullname: 'Agent Two' })
  await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
  await client.domain.update({ where: { id: domain.id }, data: { timezone: 'UTC', minNoticeHours: 0, notificationEmails: ['team@example.com'] } })
  return { domain, owner, agent }
}

async function buyer(domainId: string, phone: string, name: string) {
  const customer = await seedCustomer({ domainId, name, phone })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'LIVE' })
  const lead = await seedLead({ domainId, customerId: customer.id, roomId: room.id })
  return { customer, room, lead }
}

describe('Overseas buyers (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
  })

  it('books a video call with the meeting link only when the website offers them', async () => {
    const { domain } = await team()
    const { customer, room } = await buyer(domain.id, '+971501234567', 'Imran Dubai')
    const base = { domainId: domain.id, roomId: room.id, customerId: customer.id, name: 'Imran Dubai', email: 'imran@example.com', visitorTimezone: 'Asia/Dubai' }

    await expect(bookVisit({ ...base, startsAt: weekdaySlot(), mode: 'VIDEO' })).rejects.toMatchObject({ code: 'VIDEO_VISITS_OFF' })

    await client.domain.update({ where: { id: domain.id }, data: { videoVisitsEnabled: true, videoMeetingUrl: 'https://meet.example.com/lakeview' } })
    const { booking } = await bookVisit({ ...base, startsAt: weekdaySlot(), mode: 'VIDEO' })
    expect(booking).toMatchObject({ mode: 'VIDEO', meetingUrl: 'https://meet.example.com/lakeview', visitorTimezone: 'Asia/Dubai' })

    const toBuyer = vi.mocked(sendMail).mock.calls.map((c) => c[0]).find((m) => m.to === 'imran@example.com')!
    expect(toBuyer.subject).toBe('Video call confirmed - Lakeview Realty')
    // 11:00 UTC is 3:00 pm in Dubai: the buyer reads their own clock first.
    expect(toBuyer.text).toContain('3:00 pm your time (11:00 am UTC time)')
    expect(toBuyer.text).toContain('Join the video call: https://meet.example.com/lakeview')
    expect(String(toBuyer.attachments?.[0]?.content)).toContain('LOCATION:https://meet.example.com/lakeview')

    // A site visit stays a site visit, with no link.
    const site = await bookVisit({ ...base, startsAt: new Date(weekdaySlot().getTime() + 3_600_000) })
    expect(site.booking).toMatchObject({ mode: 'SITE', meetingUrl: null })
  })

  it('filters leads to buyers abroad and names their country', async () => {
    const { domain, owner } = await team()
    await buyer(domain.id, '+971501234567', 'Imran Dubai')
    await buyer(domain.id, '00447700900123', 'Sana London')
    await buyer(domain.id, '03001234567', 'Ali Lahore')
    await buyer(domain.id, '042 35761234', 'Office Landline')

    const all = await listLeads(domain.id, owner.id, parseLeadFilters({}), 0)
    expect(all.total).toBe(4)
    const abroad = await listLeads(domain.id, owner.id, parseLeadFilters({ abroad: '1' }), 0)
    expect(abroad.rows.map((r) => [r.name, r.country]).sort()).toEqual([
      ['Imran Dubai', 'UAE'],
      ['Sana London', 'UK'],
    ])
    // Search and the abroad filter combine.
    const sana = await listLeads(domain.id, owner.id, parseLeadFilters({ abroad: '1', q: 'sana' }), 0)
    expect(sana.rows.map((r) => r.name)).toEqual(['Sana London'])
  })

  it('lets owners list approvals and share a project page; agents only read', async () => {
    const { domain, owner, agent } = await team()
    const project = await seedProject({ domainId: domain.id, name: 'Lake City Heights', status: 'ACTIVE', isPublic: true })
    await client.propertyUnit.createMany({
      data: [
        { domainId: domain.id, projectId: project.id, code: 'A-1', kind: 'Apartment', price: BigInt(25_000_000) },
        { domainId: domain.id, projectId: project.id, code: 'A-2', kind: 'Apartment', price: BigInt(22_000_000) },
        { domainId: domain.id, projectId: project.id, code: 'S-1', kind: 'Shop', price: BigInt(40_000_000), status: 'SOLD' },
      ],
    })

    vi.mocked(currentUser).mockResolvedValue({ id: agent.clerkId } as any)
    expect(await onCreateProjectApproval(project.id, { title: 'NOC', authority: 'LDA' })).toMatchObject({ ok: false, error: 'FORBIDDEN' })
    expect(await onGetProjectApprovals(project.id)).toMatchObject({ ok: true, data: { canManage: false, approvals: [] } })

    vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as any)
    const bad = await onCreateProjectApproval(project.id, { title: 'NOC', authority: 'LDA', verifyUrl: 'http://lda.example.com' })
    expect(bad).toMatchObject({ ok: false, error: 'VALIDATION' })
    const noc = await onCreateProjectApproval(project.id, { title: 'NOC', authority: 'LDA', reference: 'LDA/TP/118', issuedOn: '2025-03-31', verifyUrl: 'https://lda.example.com/schemes' })
    const plan = await onCreateProjectApproval(project.id, { title: 'Layout plan approval', authority: 'LDA' })
    if (!noc.ok || !plan.ok) throw new Error('create failed')
    expect(noc.data).toMatchObject({ reference: 'LDA/TP/118', issuedOn: '2025-03-31' })
    expect((await onUpdateProjectApproval(plan.data.id, { title: 'Layout plan approval', authority: 'LDA', reference: 'LP-9' })).ok).toBe(true)

    const on = await onSetProjectPage(project.id, true)
    if (!on.ok || !on.data.pageUrl) throw new Error('page failed')
    const token = on.data.pageUrl.split('/p/')[1]!
    // Turning it on again keeps the link buyers already have.
    expect(await onSetProjectPage(project.id, true)).toMatchObject({ ok: true, data: { pageUrl: on.data.pageUrl } })

    const page = await getPublicProject(token)
    expect(page?.project.name).toBe('Lake City Heights')
    expect(page?.approvals.map((a) => [a.title, a.reference])).toEqual([
      ['NOC', 'LDA/TP/118'],
      ['Layout plan approval', 'LP-9'],
    ])
    expect(page?.units).toEqual({ available: 2, availableFrom: 22_000_000, kinds: [{ kind: 'Apartment', count: 2 }] })

    // Another website's owner can't touch these approvals.
    const other = await seedDomain()
    const outsider = await seedUser()
    await seedDomainMember({ domainId: other.id, userId: outsider.id, role: 'OWNER' })
    vi.mocked(currentUser).mockResolvedValue({ id: outsider.clerkId } as any)
    expect(await onDeleteProjectApproval(noc.data.id)).toMatchObject({ ok: false, error: 'FORBIDDEN' })

    // A hidden project shows nothing, and turning the page off kills the link.
    await client.realEstateProject.update({ where: { id: project.id }, data: { isPublic: false } })
    expect(await getPublicProject(token)).toBeNull()
    await client.realEstateProject.update({ where: { id: project.id }, data: { isPublic: true } })
    vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as any)
    expect(await onSetProjectPage(project.id, false)).toMatchObject({ ok: true, data: { pageUrl: null } })
    expect(await getPublicProject(token)).toBeNull()
    expect((await onDeleteProjectApproval(noc.data.id)).ok).toBe(true)
  })
})
