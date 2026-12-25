import { describe, it, expect, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { ensureLeadForRoomStandalone } from '@/server/leads'
import { runLeadNurture } from '@/server/follow-ups/nurture'
import { runVisitMessages } from '@/server/follow-ups/visits'
import { queueDailyDigests } from '@/server/follow-ups/digest'
import { processPendingDeliveries, type NotificationSender } from '@/server/communications/communication.service'
import type { RenderedNotification } from '@/server/communications/communication.types'
import { onGetFollowUpSettings, onUpdateFollowUpSettings } from '@/actions/follow-up-settings'
import { onStopLeadFollowUps } from '@/actions/communications'
import { uid, seedDomain, seedCustomer, seedRoom, seedProject, seedUser, seedDomainMember, cleanup } from './seed'

const HOUR = 3_600_000
/** 12:00 in Karachi (UTC+5). */
const NOON_PKT = new Date('2026-12-16T07:00:00Z')

async function workspace(options: { followUps?: boolean; whatsapp?: boolean; templates?: string[]; digest?: boolean } = {}) {
  const domain = await seedDomain({ name: 'Skyline Realty' })
  await client.domain.update({
    where: { id: domain.id },
    data: { timezone: 'Asia/Karachi', notificationEmails: ['sales@example.com'] },
  })
  await client.chatBot.create({
    data: { domainId: domain.id, followUpsEnabled: options.followUps ?? true, dailyDigestEnabled: options.digest ?? true },
  })
  if (options.whatsapp) {
    await client.whatsAppConfig.create({
      data: { domainId: domain.id, phoneNumberId: `pn-${uid().slice(0, 12)}`, accessTokenCiphertext: 'x', isActive: true, businessAccountId: 'waba' },
    })
  }
  for (const name of options.templates ?? []) {
    await client.whatsAppTemplate.create({
      data: {
        domainId: domain.id,
        businessAccountId: 'waba',
        metaTemplateId: uid(),
        name,
        language: 'en',
        category: name === 'lead_follow_up' ? 'MARKETING' : 'UTILITY',
        status: 'APPROVED',
        components: [],
      },
    })
  }
  return domain
}

async function lead(domainId: string, contact: { phone?: string; email?: string; name?: string } = { phone: '+923001234567', email: 'ali@example.com', name: 'Ali Khan' }) {
  const project = await seedProject({ domainId, name: `Skyline Heights ${uid().slice(0, 4)}` })
  const customer = await seedCustomer({ domainId, ...contact })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'BOT', projectId: project.id })
  const created = await ensureLeadForRoomStandalone(room.id)
  if (!created) throw new Error('lead not created')
  return { lead: created, customer, room, project }
}

/** Makes a lead look captured `hoursAgo`, with its first follow-up due now. */
async function age(leadId: string, now: Date, hoursAgo: number) {
  await client.lead.update({ where: { id: leadId }, data: { createdAt: new Date(now.getTime() - hoursAgo * HOUR) } })
  await client.leadNurture.update({ where: { leadId }, data: { nextAt: new Date(now.getTime() - 60_000) } })
}

const deliveries = (domainId: string, eventType: string) =>
  client.communicationDelivery.findMany({ where: { domainId, eventType: eventType as never }, orderBy: { createdAt: 'asc' } })

describe('follow-ups (real PostgreSQL)', () => {
  afterEach(async () => {
    await cleanup()
  })

  it('enrolls new leads only when follow-ups are on', async () => {
    const on = await workspace()
    const { lead: l } = await lead(on.id)
    const nurture = await client.leadNurture.findUniqueOrThrow({ where: { leadId: l.id } })
    expect(nurture).toMatchObject({ status: 'ACTIVE', step: 0 })
    expect(nurture.nextAt!.getTime() - l.createdAt.getTime()).toBe(24 * HOUR)

    const off = await workspace({ followUps: false })
    const { lead: l2 } = await lead(off.id)
    expect(await client.leadNurture.count({ where: { leadId: l2.id } })).toBe(0)
  })

  it('sends on WhatsApp with an approved template, else by email; once, even with concurrent runs', async () => {
    const wa = await workspace({ whatsapp: true, templates: ['lead_follow_up'] })
    const { lead: l1 } = await lead(wa.id)
    await age(l1.id, NOON_PKT, 25)

    const noTemplate = await workspace({ whatsapp: true })
    const { lead: l2 } = await lead(noTemplate.id)
    await age(l2.id, NOON_PKT, 25)

    const [a, b] = await Promise.all([runLeadNurture({ now: NOON_PKT }), runLeadNurture({ now: NOON_PKT })])
    expect(a.sent + b.sent).toBeGreaterThanOrEqual(2)

    const first = await deliveries(wa.id, 'LEAD_NURTURE')
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ channel: 'WHATSAPP', recipient: '923001234567', idempotencyKey: `nurture:${l1.id}:1` })
    const second = await deliveries(noTemplate.id, 'LEAD_NURTURE')
    expect(second).toMatchObject([{ channel: 'EMAIL', recipient: 'ali@example.com' }])

    const n = await client.leadNurture.findUniqueOrThrow({ where: { leadId: l1.id } })
    expect(n).toMatchObject({ status: 'ACTIVE', step: 1 })
    // Next one at 72 h after capture.
    expect(n.nextAt!.getTime()).toBe(NOON_PKT.getTime() - 25 * HOUR + 72 * HOUR)
    const notes = await client.leadActivity.findMany({ where: { leadId: l1.id, type: 'NOTE_ADDED' } })
    expect(notes.map((x) => x.metadata)).toContainEqual({ autoFollowUp: 1, channel: 'WHATSAPP' })
  })

  it('waits for daytime and for live conversations, and stops when the lead replies, books or moves on', async () => {
    const d = await workspace()
    const night = new Date('2026-12-16T17:00:00Z') // 22:00 PKT

    const sleeping = await lead(d.id)
    await age(sleeping.lead.id, night, 25)
    await runLeadNurture({ now: night })
    expect((await client.leadNurture.findUniqueOrThrow({ where: { leadId: sleeping.lead.id } })).nextAt!.toISOString()).toBe(
      '2026-12-17T05:00:00.000Z'
    )

    const chatting = await lead(d.id)
    await age(chatting.lead.id, NOON_PKT, 25)
    await client.chatMessage.create({
      data: { chatRoomId: chatting.room.id, message: 'Still thinking', senderType: 'VISITOR', createdAt: new Date(NOON_PKT.getTime() - HOUR) },
    })

    const replied = await lead(d.id)
    await age(replied.lead.id, NOON_PKT, 80)
    await client.leadNurture.update({ where: { leadId: replied.lead.id }, data: { step: 1, lastSentAt: new Date(NOON_PKT.getTime() - 50 * HOUR) } })
    await client.chatMessage.create({
      data: { chatRoomId: replied.room.id, message: 'Price?', senderType: 'VISITOR', createdAt: new Date(NOON_PKT.getTime() - 30 * HOUR) },
    })

    const booked = await lead(d.id)
    await age(booked.lead.id, NOON_PKT, 25)
    await client.booking.create({
      data: { domainId: d.id, customerId: booked.customer.id, startsAt: new Date(NOON_PKT.getTime() + 48 * HOUR), endsAt: new Date(NOON_PKT.getTime() + 49 * HOUR) },
    })

    const moved = await lead(d.id)
    await age(moved.lead.id, NOON_PKT, 25)
    await client.lead.update({ where: { id: moved.lead.id }, data: { status: 'NEGOTIATION' } })

    // Phone that cannot be used for WhatsApp, and no email.
    const noContact = await lead(d.id, { name: 'Nobody', phone: 'call me' })
    await age(noContact.lead.id, NOON_PKT, 25)

    await runLeadNurture({ now: NOON_PKT })
    const state = async (leadId: string) => client.leadNurture.findUniqueOrThrow({ where: { leadId } })
    expect((await state(chatting.lead.id)).nextAt!.getTime()).toBe(NOON_PKT.getTime() + 11 * HOUR)
    expect(await state(replied.lead.id)).toMatchObject({ status: 'STOPPED', stopReason: 'replied' })
    expect(await state(booked.lead.id)).toMatchObject({ status: 'STOPPED', stopReason: 'booked' })
    expect(await state(moved.lead.id)).toMatchObject({ status: 'STOPPED', stopReason: 'progressed' })
    expect(await state(noContact.lead.id)).toMatchObject({ status: 'STOPPED', stopReason: 'no_contact' })
    expect(await deliveries(d.id, 'LEAD_NURTURE')).toHaveLength(0)
  })

  it('renders the follow-up email for the step and completes after the last one', async () => {
    const d = await workspace()
    const { lead: l, project } = await lead(d.id, { email: 'sara@example.com', name: 'Sara Ahmed' })
    await age(l.id, NOON_PKT, 25)
    await client.leadNurture.update({ where: { leadId: l.id }, data: { step: 2 } })
    await runLeadNurture({ now: NOON_PKT })
    expect(await client.leadNurture.findUniqueOrThrow({ where: { leadId: l.id } })).toMatchObject({ status: 'COMPLETED', step: 3 })

    const sent: RenderedNotification[] = []
    const sender: NotificationSender = async ({ rendered }) => {
      sent.push(rendered)
      return { status: 'ACCEPTED' }
    }
    await processPendingDeliveries({ channel: 'EMAIL', now: NOON_PKT, sender })
    const email = sent.find((r) => r.channel === 'EMAIL' && r.content.subject.includes('keep you posted'))
    expect(email).toBeDefined()
    if (email?.channel !== 'EMAIL') throw new Error('expected email')
    expect(email.content.text).toContain('Hi Sara,')
    expect(email.content.text).toContain(project.name)
  })

  it('sends visit reminders once in office time, skips late bookings and cancelled visits, and thanks after', async () => {
    const d = await workspace({ whatsapp: true, templates: ['visit_reminder'] })
    const customer = await seedCustomer({ domainId: d.id, name: 'Ali', phone: '+923001234567' })
    const mk = (startsInH: number, createdHoursAgo: number, extra: Record<string, unknown> = {}) =>
      client.booking.create({
        data: {
          domainId: d.id,
          customerId: customer.id,
          name: 'Ali',
          email: 'ali@example.com',
          phone: '+923001234567',
          startsAt: new Date(NOON_PKT.getTime() + startsInH * HOUR),
          endsAt: new Date(NOON_PKT.getTime() + (startsInH + 1) * HOUR),
          createdAt: new Date(NOON_PKT.getTime() - createdHoursAgo * HOUR),
          ...extra,
        },
      })
    const tomorrow = await mk(23, 48)
    const lastMinute = await mk(10, 1)
    const done = await mk(-4, 72)
    // Staff marked these on the Appointments page: a no-show still gets the "pick a new time" message, a cancelled visit none.
    const missed = await mk(-5, 72, { status: 'NO_SHOW' })
    await mk(-5, 72, { status: 'CANCELLED' })

    const [a, b] = await Promise.all([runVisitMessages({ now: NOON_PKT }), runVisitMessages({ now: NOON_PKT })])
    expect(a.reminders24h + b.reminders24h).toBe(1)
    expect(a.afterVisit + b.afterVisit).toBe(2)

    const reminders = await deliveries(d.id, 'VISIT_REMINDER')
    expect(reminders.map((r) => r.channel).sort()).toEqual(['EMAIL', 'WHATSAPP'])
    expect(reminders.every((r) => (r.metadata as { bookingId: string }).bookingId === tomorrow.id)).toBe(true)
    expect((await client.booking.findUniqueOrThrow({ where: { id: lastMinute.id } })).reminder24hSentAt).not.toBeNull()
    // No approved visit_follow_up template: the thank-you goes by email only.
    expect((await deliveries(d.id, 'VISIT_FOLLOW_UP')).map((r) => [r.channel, (r.metadata as { bookingId: string }).bookingId]).sort()).toEqual(
      [
        ['EMAIL', done.id],
        ['EMAIL', missed.id],
      ].sort(),
    )

    const sent: RenderedNotification[] = []
    const sender: NotificationSender = async ({ rendered }) => {
      sent.push(rendered)
      return { status: 'ACCEPTED' }
    }
    await processPendingDeliveries({ channel: 'WHATSAPP', now: NOON_PKT, sender })
    expect(sent).toEqual([
      {
        channel: 'WHATSAPP',
        content: { templateName: 'visit_reminder', languageCode: 'en', parameters: ['Ali', 'Skyline Realty', 'Thu 17 Dec, 11:00 am'] },
      },
    ])

    // Cancelled after queueing: the email is not sent.
    await client.booking.update({ where: { id: tomorrow.id }, data: { status: 'CANCELLED' } })
    const emails: RenderedNotification[] = []
    await processPendingDeliveries({
      channel: 'EMAIL',
      now: NOON_PKT,
      sender: async ({ rendered }) => {
        emails.push(rendered)
        return { status: 'ACCEPTED' }
      },
    })
    expect(emails.some((e) => e.channel === 'EMAIL' && e.content.subject.startsWith('Reminder'))).toBe(false)
    expect(emails.some((e) => e.channel === 'EMAIL' && e.content.subject.startsWith('Thanks for your visit'))).toBe(true)
  })

  it('queues the daily summary once from 9 am office time, with hot leads first', async () => {
    const d = await workspace()
    const quiet = await workspace()
    await lead(d.id, { name: 'Cold Caller', email: 'cold@example.com' })
    const hot = await lead(d.id)
    await client.leadQualification.create({ data: { roomId: hot.room.id, domainId: d.id, budget: '2 crore', timeline: 'within 1 month', propertyType: 'apartment' } })

    const early = new Date('2026-12-16T03:00:00Z') // 08:00 PKT
    await queueDailyDigests({ now: early })
    expect(await deliveries(d.id, 'DAILY_DIGEST')).toHaveLength(0)

    const nine = new Date('2026-12-16T04:05:00Z') // 09:05 PKT
    await Promise.all([queueDailyDigests({ now: nine }), queueDailyDigests({ now: nine })])
    await queueDailyDigests({ now: new Date(nine.getTime() + 2 * HOUR) })
    const queued = await deliveries(d.id, 'DAILY_DIGEST')
    expect(queued).toMatchObject([{ recipient: 'sales@example.com', idempotencyKey: `digest:${d.id}:2026-12-16:sales@example.com` }])
    // Nothing to report: no email.
    expect(await deliveries(quiet.id, 'DAILY_DIGEST')).toHaveLength(0)

    const sent: RenderedNotification[] = []
    await processPendingDeliveries({
      channel: 'EMAIL',
      now: nine,
      sender: async ({ rendered }) => {
        sent.push(rendered)
        return { status: 'ACCEPTED' }
      },
    })
    const digest = sent.find((r) => r.channel === 'EMAIL' && r.content.subject.includes('new leads'))
    if (digest?.channel !== 'EMAIL') throw new Error('expected digest')
    expect(digest.content.subject).toContain('2 new leads (1 hot)')
    const text = digest.content.text
    expect(text.indexOf('🔥 Ali Khan')).toBeGreaterThan(-1)
    expect(text.indexOf('🔥 Ali Khan')).toBeLessThan(text.indexOf('Cold Caller'))
  })

  it('settings: owners save, members read; a member can stop a lead’s follow-ups', async () => {
    const d = await workspace({ followUps: false, whatsapp: true, templates: ['visit_reminder'] })
    const owner = await seedUser({ email: `${uid()}@example.com` })
    const member = await seedUser({ email: `${uid()}@example.com` })
    await seedDomainMember({ domainId: d.id, userId: owner.id, role: 'OWNER' })
    await seedDomainMember({ domainId: d.id, userId: member.id, role: 'AGENT' })

    vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as never)
    const bad = await onUpdateFollowUpSettings(d.id, { followUpsEnabled: true, followUpDays: [3, 1], visitWhatsAppEnabled: true, dailyDigestEnabled: true })
    expect(bad.ok).toBe(false)
    const ok = await onUpdateFollowUpSettings(d.id, { followUpsEnabled: true, followUpDays: [0.5, 2, 5], visitWhatsAppEnabled: false, dailyDigestEnabled: true })
    expect(ok.ok).toBe(true)
    expect((await client.chatBot.findUniqueOrThrow({ where: { domainId: d.id } })).followUpDelaysHours).toEqual([12, 48, 120])

    vi.mocked(currentUser).mockResolvedValue({ id: member.clerkId } as never)
    const view = await onGetFollowUpSettings(d.id)
    if (!view.ok) throw new Error('view failed')
    expect(view.data).toMatchObject({ followUpsEnabled: true, followUpDays: [0.5, 2, 5], visitWhatsAppEnabled: false, whatsappConnected: true })
    expect(Object.fromEntries(view.data.templates.map((t) => [t.name, t.status]))).toEqual({
      lead_follow_up: null,
      unit_available: null,
      visit_reminder: 'APPROVED',
      visit_follow_up: null,
    })
    expect((await onUpdateFollowUpSettings(d.id, { followUpsEnabled: false, followUpDays: [1], visitWhatsAppEnabled: true, dailyDigestEnabled: false })).ok).toBe(false)

    const { lead: l } = await lead(d.id)
    const stopped = await onStopLeadFollowUps(l.id)
    expect(stopped.ok && stopped.data).toEqual({ stopped: true })
    expect(await client.leadNurture.findUniqueOrThrow({ where: { leadId: l.id } })).toMatchObject({ status: 'STOPPED', stopReason: 'manual' })
  })
})
