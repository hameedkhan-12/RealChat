import { describe, it, expect, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { onGetSalesReport } from '@/actions/reports'
import { onGetFollowUpSettings, onUpdateFollowUpSettings } from '@/actions/follow-up-settings'
import { queueWeeklyReports } from '@/server/reports/weekly'
import { processPendingDeliveries } from '@/server/communications/communication.service'
import type { RenderedNotification } from '@/server/communications/communication.types'
import { uid, seedDomain, seedCustomer, seedUser, seedDomainMember, cleanup } from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

/** Karachi is UTC+5: `pkt('2026-12-08 22:00')` is that wall-clock time in the office. */
const pkt = (local: string) => new Date(new Date(`${local.replace(' ', 'T')}:00Z`).getTime() - 5 * 3_600_000)
const sec = (d: Date, s: number) => new Date(d.getTime() + s * 1000)
/** Monday 14 Dec 2026, 10:00 office time: the report covers 7–13 Dec. */
const MONDAY_10 = pkt('2026-12-14 10:00')

async function workspace(name = 'Skyline Realty') {
  const domain = await seedDomain({ name })
  await client.domain.update({ where: { id: domain.id }, data: { timezone: 'Asia/Karachi', notificationEmails: ['owner@example.com', 'sales@example.com'] } })
  await client.chatBot.create({ data: { domainId: domain.id } })
  const owner = await seedUser({ fullname: 'Hameed', email: 'owner@example.com' })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  return { domain, owner }
}

async function conversation(
  domainId: string,
  input: { at: Date; channel?: 'WIDGET' | 'WHATSAPP'; replies?: Array<{ after: number; by: 'BOT' | 'AGENT'; userId?: string }>; visitor?: boolean }
) {
  const customer = await seedCustomer({ domainId, name: `Buyer ${uid().slice(0, 4)}` })
  const room = await client.chatRoom.create({
    data: { domainId, customerId: customer.id, channel: input.channel ?? 'WIDGET', createdAt: input.at, status: 'BOT' },
  })
  if (input.visitor !== false) {
    await client.chatMessage.create({ data: { chatRoomId: room.id, message: 'Salam, price?', senderType: 'VISITOR', createdAt: input.at } })
  }
  for (const r of input.replies ?? []) {
    await client.chatMessage.create({
      data: { chatRoomId: room.id, message: 'Reply', senderType: r.by, senderUserId: r.userId, createdAt: sec(input.at, r.after) },
    })
  }
  return { customer, room }
}

async function lead(domainId: string, c: { customer: { id: string }; room: { id: string } }, at: Date, input: { assignedTo?: string; lostReason?: string } = {}) {
  return client.lead.create({
    data: { domainId, customerId: c.customer.id, roomId: c.room.id, createdAt: at, assignedToUserId: input.assignedTo, lostReason: input.lostReason },
  })
}

async function event(domainId: string, leadId: string, eventType: 'LEAD_QUALIFIED' | 'SITE_VISIT_SCHEDULED' | 'LEAD_CONVERTED' | 'LEAD_LOST', at: Date) {
  await client.leadConversionEvent.create({ data: { domainId, leadId, eventType, occurredAt: at, dedupeKey: `${leadId}:${eventType}:${uid()}` } })
}

async function seedWeek() {
  const { domain, owner } = await workspace()
  const d = domain.id
  const asma = await seedUser({ fullname: 'Asma Tariq' })
  await seedDomainMember({ domainId: d, userId: asma.id, role: 'AGENT' })

  // Tuesday 22:00, office closed: the flow answers in 5 s, Asma in 2 min. Won.
  const a = await conversation(d, {
    at: pkt('2026-12-08 22:00'),
    replies: [{ after: 5, by: 'BOT' }, { after: 120, by: 'AGENT', userId: asma.id }],
  })
  const leadA = await lead(d, a, sec(pkt('2026-12-08 22:00'), 30), { assignedTo: asma.id })
  await event(d, leadA.id, 'LEAD_QUALIFIED', pkt('2026-12-09 10:00'))
  await event(d, leadA.id, 'SITE_VISIT_SCHEDULED', pkt('2026-12-09 11:00'))
  await event(d, leadA.id, 'LEAD_CONVERTED', pkt('2026-12-12 15:00'))

  // Wednesday noon on WhatsApp, nobody answers. Lost.
  const b = await conversation(d, { at: pkt('2026-12-09 12:00'), channel: 'WHATSAPP' })
  const leadB = await lead(d, b, pkt('2026-12-09 12:01'), { assignedTo: asma.id, lostReason: 'Budget too low' })
  await event(d, leadB.id, 'LEAD_LOST', pkt('2026-12-11 12:00'))

  // The AI answers on its own; no lead.
  const c = await conversation(d, { at: pkt('2026-12-10 15:00'), replies: [{ after: 3, by: 'BOT' }] })
  await client.aiUsageEvent.createMany({
    data: [
      { domainId: d, roomId: a.room.id, channel: 'WIDGET', provider: 'anthropic', model: 'm', outcome: 'replied', createdAt: pkt('2026-12-08 22:00') },
      { domainId: d, roomId: a.room.id, channel: 'WIDGET', provider: 'anthropic', model: 'm', outcome: 'replied', createdAt: pkt('2026-12-08 22:01') },
      { domainId: d, roomId: c.room.id, channel: 'WIDGET', provider: 'anthropic', model: 'm', outcome: 'replied', createdAt: pkt('2026-12-10 15:00') },
    ],
  })

  // The week before: one lead.
  const prev = await conversation(d, { at: pkt('2026-12-02 11:00'), replies: [{ after: 4, by: 'BOT' }] })
  await lead(d, prev, pkt('2026-12-02 11:01'))

  // A payment plan for the won lead: opened and a visit booked.
  await client.paymentPlan.create({
    data: {
      domainId: d, leadId: leadA.id, token: uid(), title: '2-bed, Tower B', totalPrice: BigInt(25_000_000), installments: [],
      createdAt: pkt('2026-12-09 10:30'), firstViewedAt: pkt('2026-12-09 10:40'), visitBookedAt: pkt('2026-12-09 11:00'),
    },
  })

  // An old lead re-contacted this week who is still looking.
  const old = await conversation(d, { at: pkt('2026-01-10 10:00'), channel: 'WHATSAPP', visitor: false })
  const oldLead = await lead(d, old, pkt('2026-01-10 10:00'))
  const campaign = await client.reactivationCampaign.create({ data: { domainId: d, name: 'Old leads', status: 'RUNNING' } })
  await client.reactivationTarget.create({
    data: {
      domainId: d, campaignId: campaign.id, leadId: oldLead.id, status: 'INTERESTED',
      sentAt: pkt('2026-12-08 11:00'), repliedAt: pkt('2026-12-08 12:00'), outcomeAt: pkt('2026-12-08 13:00'),
    },
  })
  return { domain, owner, asma }
}

describe('sales report (real PostgreSQL)', () => {
  afterEach(async () => {
    vi.clearAllMocks()
    await cleanup()
  })

  it('reports the week against the week before: funnel, speed, AI, channels, plans, old leads, team and lost reasons', async () => {
    const { domain, owner, asma } = await seedWeek()
    vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as any)

    const res = await onGetSalesReport(domain.id, { preset: 'custom', from: '2026-12-07', to: '2026-12-13' })
    if (!res.ok) throw new Error(res.error)
    const r = res.data

    expect(r.funnel).toMatchObject({
      conversations: 3, capturedLeads: 2, qualifiedLeads: 1, siteVisitsScheduled: 1, convertedLeads: 1, lostLeads: 1, conversionRate: 50,
    })
    expect(r.previous).toMatchObject({ conversations: 1, capturedLeads: 1, convertedLeads: 0 })
    expect(r.previousRange).toEqual({ from: pkt('2026-11-30 00:00').toISOString(), to: pkt('2026-12-07 00:00').toISOString() })
    expect(r.speed).toEqual({ medianFirstReplySeconds: 4, medianTeamReplySeconds: 120, unanswered: 1 })
    expect(r.afterHours).toEqual({ leads: 1, ofTotal: 2 })
    expect(r.ai).toEqual({ conversations: 2, handledAlone: 1, handedToTeam: 0, replies: 3 })
    expect(r.channels).toEqual([
      { channel: 'WIDGET', conversations: 2, leads: 1, visits: 1, won: 1 },
      { channel: 'WHATSAPP', conversations: 1, leads: 1, visits: 0, won: 0 },
    ])
    expect(r.paymentPlans).toEqual({ created: 1, opened: 1, visitsBooked: 1 })
    expect(r.oldLeads).toEqual({ messaged: 1, replied: 1, stillLooking: 1, optedOut: 0 })
    expect(r.team).toEqual([{ userId: asma.id, name: 'Asma Tariq', leads: 2, visits: 1, won: 1, lost: 1, replied: 1, medianReplySeconds: 120 }])
    expect(r.lostReasons).toEqual([{ reason: 'Budget too low', count: 1 }])
  })

  it('is for owners only, and only for their own workspace', async () => {
    const { domain, asma } = await seedWeek()
    vi.mocked(currentUser).mockResolvedValue({ id: asma.clerkId } as any)
    expect(await onGetSalesReport(domain.id)).toMatchObject({ ok: false, error: 'FORBIDDEN' })

    const other = await workspace('Other Realty')
    vi.mocked(currentUser).mockResolvedValue({ id: other.owner.clerkId } as any)
    expect(await onGetSalesReport(domain.id)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
    const own = await onGetSalesReport(other.domain.id)
    expect(own.ok && own.data.funnel.conversations).toBe(0)
  })

  it('emails last week once on Monday from 9 am, skips quiet weeks, and can be turned off', async () => {
    const { domain, owner } = await seedWeek()
    const quiet = await workspace('Quiet Realty')

    await queueWeeklyReports({ now: pkt('2026-12-14 08:30') })
    await queueWeeklyReports({ now: pkt('2026-12-13 10:00') }) // Sunday
    expect(await client.communicationDelivery.count({ where: { domainId: domain.id, eventType: 'WEEKLY_REPORT' } })).toBe(0)

    await Promise.all([queueWeeklyReports({ now: MONDAY_10 }), queueWeeklyReports({ now: MONDAY_10 })])
    await queueWeeklyReports({ now: pkt('2026-12-14 16:00') })
    const queued = await client.communicationDelivery.findMany({
      where: { domainId: domain.id, eventType: 'WEEKLY_REPORT' },
      orderBy: { recipient: 'asc' },
    })
    expect(queued.map((q) => [q.recipient, q.idempotencyKey])).toEqual([
      ['owner@example.com', `weekly-report:${domain.id}:2026-12-07:owner@example.com`],
      ['sales@example.com', `weekly-report:${domain.id}:2026-12-07:sales@example.com`],
    ])
    expect(await client.communicationDelivery.count({ where: { domainId: quiet.domain.id } })).toBe(0)

    const sent: RenderedNotification[] = []
    await processPendingDeliveries({
      channel: 'EMAIL',
      now: MONDAY_10,
      sender: async ({ rendered }) => {
        sent.push(rendered)
        return { status: 'ACCEPTED' }
      },
    })
    const email = sent.find((s) => s.channel === 'EMAIL' && s.content.subject.includes('last week'))
    if (email?.channel !== 'EMAIL') throw new Error('expected the weekly email')
    expect(email.content.subject).toBe('2 leads, 1 visit, 1 deal last week · Skyline Realty')
    expect(email.content.text).toContain('Your week in sales: 7 Dec – 13 Dec')
    expect(email.content.text).toContain('New leads: 2 (+100% vs last week)')
    expect(email.content.text).toContain('1 of your 2 new leads came in while the office was closed.')
    expect(email.content.text).toContain('Asma Tariq: 2 leads, 1 visit, 1 won, replies in 2 min')
    expect(email.content.text).toContain('Payment plans sent: 1, 100% opened, 1 visit booked')
    expect(email.content.text).toContain('Old leads: 1 messaged, 1 replied, 1 still looking')
    expect(email.content.text).toContain('The AI assistant handled 1 conversation without your team.')
    expect(email.content.text).toContain('/reports?period=custom&from=2026-12-07&to=2026-12-13')

    // Turned off: the next Monday queues nothing.
    vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as any)
    const settings = await onGetFollowUpSettings(domain.id)
    if (!settings.ok) throw new Error(settings.error)
    expect(settings.data.weeklyReportEnabled).toBe(true)
    const off = await onUpdateFollowUpSettings(domain.id, {
      followUpsEnabled: false, followUpDays: [1], visitWhatsAppEnabled: false, dailyDigestEnabled: true, weeklyReportEnabled: false,
    })
    expect(off.ok).toBe(true)
    await queueWeeklyReports({ now: pkt('2026-12-21 10:00') })
    expect(await client.communicationDelivery.count({ where: { domainId: domain.id, eventType: 'WEEKLY_REPORT' } })).toBe(2)
  })
})
