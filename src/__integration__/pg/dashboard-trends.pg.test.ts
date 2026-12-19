import { describe, it, expect, afterEach } from 'vitest'
import { client } from '@/lib/prisma'
import { loadDashboardTrends, loadTodayAgenda } from '@/server/dashboard-trends'
import { weekTrend, buildFunnel } from '@/lib/dashboard-trends'
import { uid, seedDomain, seedCustomer, seedRoom, seedLead, seedProject, cleanup } from './seed'

const TZ = 'Asia/Karachi'
// 2026-12-19 14:00 in Karachi (UTC+5).
const NOW = new Date('2026-12-19T09:00:00Z')
const at = (iso: string) => new Date(iso)

async function conversation(domainId: string, channel: 'WIDGET' | 'WHATSAPP', createdAt: Date, lead?: 'NEW' | 'QUALIFIED') {
  const customer = await seedCustomer({ domainId, name: `Buyer ${uid().slice(0, 4)}` })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'BOT' })
  await client.chatRoom.update({ where: { id: room.id }, data: { channel, createdAt } })
  if (!lead) return { customer, room, lead: null }
  const row = await seedLead({ domainId, customerId: customer.id, roomId: room.id, status: lead })
  await client.lead.update({ where: { id: row.id }, data: { createdAt } })
  return { customer, room, lead: row }
}

describe('dashboard trends (real PostgreSQL)', () => {
  afterEach(cleanup)

  it('counts each metric per local day and channel, scoped to the given websites', async () => {
    const domain = await seedDomain({ name: 'Skyline' })
    const other = await seedDomain({ name: 'Other agency' })

    // 2026-12-18 21:30 UTC is already 19 Dec in Karachi.
    const late = await conversation(domain.id, 'WHATSAPP', at('2026-12-18T21:30:00Z'), 'QUALIFIED')
    await conversation(domain.id, 'WIDGET', at('2026-12-19T05:00:00Z'), 'NEW')
    await conversation(domain.id, 'WIDGET', at('2026-12-10T05:00:00Z'))
    // Outside the 30-day window, and another tenant: both ignored.
    await conversation(domain.id, 'WIDGET', at('2026-11-01T05:00:00Z'), 'NEW')
    await conversation(other.id, 'WIDGET', at('2026-12-19T05:00:00Z'), 'NEW')

    await client.booking.create({
      data: { domainId: domain.id, customerId: late.customer.id, name: 'Late buyer', startsAt: at('2026-12-21T06:00:00Z'), endsAt: at('2026-12-21T07:00:00Z'), createdAt: at('2026-12-19T06:00:00Z') },
    })
    await client.booking.create({
      data: { domainId: domain.id, name: 'Cancelled', status: 'CANCELLED', startsAt: at('2026-12-21T06:00:00Z'), endsAt: at('2026-12-21T07:00:00Z'), createdAt: at('2026-12-19T06:00:00Z') },
    })
    await client.leadConversionEvent.create({
      data: { domainId: domain.id, leadId: late.lead!.id, roomId: late.room.id, eventType: 'LEAD_CONVERTED', occurredAt: at('2026-12-19T07:00:00Z'), dedupeKey: uid() },
    })

    const trends = await loadDashboardTrends([domain.id], TZ, NOW)
    expect(trends.days).toHaveLength(30)
    expect(trends.days.at(-1)).toBe('2026-12-19')
    expect(trends.days[0]).toBe('2026-11-20')

    const today = (m: keyof typeof trends.series) => trends.series[m].at(-1)
    expect(today('conversations')).toEqual({ day: '2026-12-19', WIDGET: 1, WHATSAPP: 1 })
    expect(today('leads')).toEqual({ day: '2026-12-19', WIDGET: 1, WHATSAPP: 1 })
    // The visit takes the channel of the buyer's conversation; the cancelled one is left out.
    expect(today('visits')).toEqual({ day: '2026-12-19', WIDGET: 0, WHATSAPP: 1 })
    expect(today('won')).toEqual({ day: '2026-12-19', WIDGET: 0, WHATSAPP: 1 })
    expect(trends.series.conversations.find((d) => d.day === '2026-12-10')).toEqual({ day: '2026-12-10', WIDGET: 1, WHATSAPP: 0 })

    expect(weekTrend(trends.series.conversations)).toMatchObject({ value: 2, previous: 1, change: 100 })
    expect(buildFunnel(trends).map((s) => [s.label, s.count, s.rate])).toEqual([
      ['Chats', 3, null],
      ['Leads', 2, 67],
      ['Visits', 1, 50],
      ['Sales', 1, 100],
    ])
  })

  it("lists today's visits, holds ending within two days and uncontacted new leads", async () => {
    const domain = await seedDomain({ name: 'Skyline' })
    const project = await seedProject({ domainId: domain.id, name: 'Skyline Heights' })
    const { lead } = await conversation(domain.id, 'WIDGET', at('2026-12-18T05:00:00Z'), 'NEW')
    await conversation(domain.id, 'WIDGET', at('2026-12-01T05:00:00Z'), 'NEW') // older than 14 days
    await conversation(domain.id, 'WIDGET', at('2026-12-18T05:00:00Z'), 'QUALIFIED') // already contacted

    const visit = (name: string, startsAt: string, status: 'CONFIRMED' | 'CANCELLED' = 'CONFIRMED') =>
      client.booking.create({ data: { domainId: domain.id, name, status, startsAt: at(startsAt), endsAt: at(startsAt) } })
    await visit('Morning', '2026-12-19T04:00:00Z')
    await visit('Evening', '2026-12-19T18:30:00Z') // 23:30 Karachi, still today
    await visit('Tomorrow', '2026-12-19T19:30:00Z') // 00:30 on the 20th in Karachi
    await visit('Cancelled', '2026-12-19T10:00:00Z', 'CANCELLED')

    const unit = (code: string, heldUntil: string) =>
      client.propertyUnit.create({ data: { domainId: domain.id, projectId: project.id, code, price: BigInt(1), status: 'ON_HOLD', heldForLeadId: lead!.id, heldUntil: at(heldUntil) } })
    await unit('A-1', '2026-12-20T09:00:00Z')
    await unit('A-2', '2026-12-25T09:00:00Z') // more than 48 hours away
    await unit('A-3', '2026-12-19T08:00:00Z') // already expired

    const today = await loadTodayAgenda([domain.id], TZ, NOW)
    expect(today.visits.map((v) => v.name)).toEqual(['Morning', 'Evening'])
    expect(today.visitsCount).toBe(2)
    expect(today.holdsEnding.map((u) => u.code)).toEqual(['A-1'])
    expect(today.holdsCount).toBe(1)
    expect(today.newLeads.map((l) => l.id)).toEqual([lead!.id])
    expect(today.newLeadsCount).toBe(1)
  })
})
