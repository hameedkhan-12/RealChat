import { describe, it, expect, afterEach } from 'vitest'
import { client } from '@/lib/prisma'
import { listLeads, loadPipeline } from '@/server/leads/list'
import { parseLeadFilters } from '@/lib/leads-list'
import { uid, seedDomain, seedCustomer, seedRoom, seedLead, seedUser, cleanup } from './seed'

const NOW = new Date('2026-12-19T09:00:00Z')
let made = 0
const filters = (sp: Record<string, string> = {}) => parseLeadFilters(sp)

async function lead(domainId: string, name: string, opts: { status?: 'NEW' | 'QUALIFIED' | 'NEGOTIATION'; agent?: string | null; channel?: 'WIDGET' | 'WHATSAPP'; activity: string; phone?: string }) {
  const customer = await seedCustomer({ domainId, name, phone: opts.phone })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'LIVE' })
  await client.chatRoom.update({ where: { id: room.id }, data: { channel: opts.channel ?? 'WIDGET', lastActivityAt: new Date(opts.activity) } })
  const l = await seedLead({ domainId, customerId: customer.id, roomId: room.id, status: opts.status ?? 'NEW', assignedToUserId: opts.agent ?? null })
  // Created in the order the test makes them, one minute apart.
  await client.lead.update({ where: { id: l.id }, data: { createdAt: new Date(Date.parse('2026-12-01T00:00:00Z') + ++made * 60_000) } })
  return l
}

describe('leads list (real PostgreSQL)', () => {
  afterEach(cleanup)

  it('filters, sorts and counts leads per stage for one website only', async () => {
    const domain = await seedDomain()
    const me = await seedUser({ fullname: 'Hameed Khan' })
    const asma = await seedUser({ fullname: 'Asma Tariq' })

    const bilal = await lead(domain.id, 'Bilal Ahmed', { status: 'NEGOTIATION', agent: me.id, activity: '2026-12-19T08:00:00Z', phone: '+923001234567' })
    const sara = await lead(domain.id, 'Sara Malik', { status: 'QUALIFIED', agent: asma.id, channel: 'WHATSAPP', activity: '2026-12-18T08:00:00Z' })
    const usman = await lead(domain.id, 'Usman Ali', { activity: '2026-12-17T08:00:00Z' })

    await client.leadFollowUp.create({ data: { domainId: domain.id, leadId: sara.id, assignedToUserId: asma.id, title: 'Call back', dueAt: new Date('2026-12-18T09:00:00Z') } })
    await client.leadFollowUp.create({ data: { domainId: domain.id, leadId: bilal.id, assignedToUserId: me.id, title: 'Send plan', dueAt: new Date('2026-12-20T09:00:00Z') } })

    // Another website's lead never shows.
    const other = await seedDomain()
    await lead(other.id, 'Bilal Someone', { activity: '2026-12-19T08:30:00Z' })

    const all = await listLeads(domain.id, me.id, filters(), 0, NOW)
    expect(all.rows.map((r) => r.id)).toEqual([bilal.id, sara.id, usman.id])
    expect(all).toMatchObject({ total: 3, hasMore: false, stageCounts: { NEGOTIATION: 1, QUALIFIED: 1, NEW: 1 } })
    expect(all.rows[0]).toMatchObject({ name: 'Bilal Ahmed', agent: 'Hameed Khan', channel: 'WIDGET', nextFollowUp: { title: 'Send plan' } })

    const ids = async (sp: Record<string, string>) => (await listLeads(domain.id, me.id, filters(sp), 0, NOW)).rows.map((r) => r.id)
    expect(await ids({ agent: 'me' })).toEqual([bilal.id])
    expect(await ids({ agent: 'none' })).toEqual([usman.id])
    expect(await ids({ agent: asma.id })).toEqual([sara.id])
    expect(await ids({ channel: 'WHATSAPP' })).toEqual([sara.id])
    expect(await ids({ overdue: '1' })).toEqual([sara.id])
    expect(await ids({ q: 'bilal' })).toEqual([bilal.id])
    expect(await ids({ q: '300 1234' })).toEqual([bilal.id])
    expect(await ids({ sort: 'oldest' })).toEqual([bilal.id, sara.id, usman.id])
    expect(await ids({ sort: 'newest' })).toEqual([usman.id, sara.id, bilal.id])

    // A stage tab narrows the rows but the tab counts still cover every stage.
    const qualified = await listLeads(domain.id, me.id, filters({ stage: 'QUALIFIED' }), 0, NOW)
    expect(qualified.rows.map((r) => r.id)).toEqual([sara.id])
    expect(qualified.stageCounts).toEqual({ NEGOTIATION: 1, QUALIFIED: 1, NEW: 1 })

    // Paging continues where the last page ended.
    expect((await listLeads(domain.id, me.id, filters(), 2, NOW)).rows.map((r) => r.id)).toEqual([usman.id])
  })

  it('loads the pipeline board: a few leads per stage, latest activity first, with filters', async () => {
    const domain = await seedDomain()
    const me = await seedUser({ fullname: 'Hameed Khan' })
    const a = await lead(domain.id, 'A', { status: 'QUALIFIED', agent: me.id, activity: '2026-12-18T08:00:00Z' })
    const b = await lead(domain.id, 'B', { status: 'QUALIFIED', activity: '2026-12-19T08:00:00Z' })
    const c = await lead(domain.id, 'C', { status: 'QUALIFIED', activity: '2026-12-17T08:00:00Z' })
    const n = await lead(domain.id, 'N', { status: 'NEW', agent: me.id, activity: '2026-12-16T08:00:00Z' })

    const board = await loadPipeline(domain.id, me.id, filters(), 2, NOW)
    expect(board.rows.map((r) => r.id)).toEqual([n.id, b.id, a.id])
    expect(board).toMatchObject({ total: 4, stageCounts: { QUALIFIED: 3, NEW: 1 } })
    expect(c.id).not.toBe(a.id) // the third qualified lead waits for "Show more"

    const mine = await loadPipeline(domain.id, me.id, filters({ agent: 'me' }), 2, NOW)
    expect(mine.rows.map((r) => r.id)).toEqual([n.id, a.id])
    expect(mine.stageCounts).toEqual({ QUALIFIED: 1, NEW: 1 })
  })
})
