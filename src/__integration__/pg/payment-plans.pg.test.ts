import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { sendMail } from '@/lib/mail'
import { onCreatePaymentPlan, onGetPaymentPlanPanel, onRevokePaymentPlan } from '@/actions/payment-plans'
import {
  bookVisitFromPlan,
  getPublicPaymentPlan,
  recordPaymentPlanView,
  VIEW_LOG_INTERVAL_MS,
} from '@/server/payment-plans'
import { buildSchedule } from '@/lib/payment-plans'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, seedLead, cleanup } from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

async function setup() {
  const domain = await seedDomain({ name: 'Skyline Realty' })
  const agent = await seedUser({ fullname: 'Sara Agent', email: 'sara@example.com' })
  await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
  const customer = await seedCustomer({ domainId: domain.id, name: 'Ali Raza', phone: '03001234567' })
  const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE' })
  const lead = await seedLead({ domainId: domain.id, customerId: customer.id, roomId: room.id, assignedToUserId: agent.id })
  vi.mocked(currentUser).mockResolvedValue({ id: agent.clerkId } as any)
  return { domain, agent, customer, room, lead }
}

const input = () => ({
  title: '2-bed apartment, Tower B',
  totalPrice: 25_000_000,
  installments: buildSchedule({ totalPrice: 25_000_000, downPaymentPct: 20, possessionPct: 10, installments: 36, frequency: 'MONTHLY' }),
  validUntil: '2099-12-31',
})

describe('payment-plan links (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
  })

  it('creates a link, logs it on the lead and shows the buyer page', async () => {
    const { lead, customer } = await setup()
    const res = await onCreatePaymentPlan(lead.id, input())
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.url).toMatch(/^http:\/\/localhost:3000\/plan\/[A-Za-z0-9_-]{22}$/)
    expect(res.data.totalPrice).toBe(25_000_000)

    const activity = await client.leadActivity.findFirst({ where: { leadId: lead.id, type: 'PAYMENT_PLAN_CREATED' } })
    expect(activity?.note).toContain('PKR 25,000,000')

    const page = await getPublicPaymentPlan(res.data.token)
    expect(page).toMatchObject({ title: '2-bed apartment, Tower B', buyerFirstName: 'Ali', agentName: 'Sara Agent', expired: false })
    expect(page!.company.name).toBe('Skyline Realty')

    const panel = await onGetPaymentPlanPanel(customer.id)
    expect(panel.ok && panel.data.plans.map((p) => p.id)).toEqual([res.data.id])
  })

  it('rejects a schedule that does not add up to the price', async () => {
    const { lead } = await setup()
    const res = await onCreatePaymentPlan(lead.id, { ...input(), totalPrice: 26_000_000 })
    expect(res).toMatchObject({ ok: false, error: 'VALIDATION' })
  })

  it('is refused on a plan without the feature', async () => {
    const { lead, domain } = await setup()
    const d = await client.domain.findUniqueOrThrow({ where: { id: domain.id }, select: { workspaceId: true } })
    await client.workspace.update({ where: { id: d.workspaceId }, data: { plan: 'STARTER', subscriptionStatus: 'ACTIVE' } })
    const res = await onCreatePaymentPlan(lead.id, input())
    expect(res).toMatchObject({ ok: false, error: 'PLAN_FEATURE', status: 402 })
  })

  it('does not let a member of another website create or read plans', async () => {
    const { lead, customer } = await setup()
    const other = await seedDomain()
    const outsider = await seedUser()
    await seedDomainMember({ domainId: other.id, userId: outsider.id, role: 'OWNER' })
    vi.mocked(currentUser).mockResolvedValue({ id: outsider.clerkId } as any)
    expect(await onCreatePaymentPlan(lead.id, input())).toMatchObject({ ok: false, error: 'FORBIDDEN' })
    expect(await onGetPaymentPlanPanel(customer.id)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
  })

  it('counts opens, logs them at most every 30 minutes and emails the owner once', async () => {
    const { lead } = await setup()
    const res = await onCreatePaymentPlan(lead.id, input())
    if (!res.ok) throw new Error('create failed')
    const t0 = new Date()

    await recordPaymentPlanView(res.data.token, t0)
    await recordPaymentPlanView(res.data.token, new Date(t0.getTime() + 60_000))
    await recordPaymentPlanView(res.data.token, new Date(t0.getTime() + VIEW_LOG_INTERVAL_MS + 120_000))

    const plan = await client.paymentPlan.findUniqueOrThrow({ where: { id: res.data.id } })
    expect(plan.viewCount).toBe(3)
    expect(plan.firstViewedAt?.getTime()).toBe(t0.getTime())
    const views = await client.leadActivity.findMany({ where: { leadId: lead.id, type: 'PAYMENT_PLAN_VIEWED' }, orderBy: { createdAt: 'asc' } })
    expect(views.map((v) => v.note)).toEqual([
      'Opened "2-bed apartment, Tower B" for the first time',
      'Opened "2-bed apartment, Tower B" again (3 opens)',
    ])
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendMail).mock.calls[0]![0]).toMatchObject({ to: ['sara@example.com'], subject: 'Ali Raza just opened their payment plan' })
  })

  it('a withdrawn link stops opening and stops counting', async () => {
    const { lead } = await setup()
    const res = await onCreatePaymentPlan(lead.id, input())
    if (!res.ok) throw new Error('create failed')
    expect((await onRevokePaymentPlan(res.data.id)).ok).toBe(true)
    expect(await getPublicPaymentPlan(res.data.token)).toBeNull()
    expect(await recordPaymentPlanView(res.data.token)).toEqual({ counted: false })
    expect(await getPublicPaymentPlan('not-a-real-token')).toBeNull()
  })

  it('books a visit for the lead without an email address', async () => {
    const { lead, customer, domain } = await setup()
    const res = await onCreatePaymentPlan(lead.id, input())
    if (!res.ok) throw new Error('create failed')
    // Tomorrow 11:00 in Asia/Karachi on the default weekday schedule; move to a weekday if needed.
    const d = new Date(Date.now() + 2 * 86_400_000)
    while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1)
    await client.domain.update({ where: { id: domain.id }, data: { timezone: 'UTC', minNoticeHours: 0 } })
    const startsAt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 11, 0))

    const booked = await bookVisitFromPlan({ token: res.data.token, startsAt, name: 'Ali Raza', phone: '03001234567' })
    const booking = await client.booking.findUniqueOrThrow({ where: { id: booked.bookingId } })
    expect(booking.customerId).toBe(customer.id)
    expect(booking.email).toBeNull()
    expect(booking.phone).toBe('03001234567')
    const plan = await client.paymentPlan.findUniqueOrThrow({ where: { id: res.data.id } })
    expect(plan.visitBookedAt).not.toBeNull()
    expect(await client.leadActivity.count({ where: { leadId: lead.id, type: 'PAYMENT_PLAN_VISIT_BOOKED' } })).toBe(1)
  })

  it('an expired offer shows as expired and cannot book', async () => {
    const { lead } = await setup()
    const res = await onCreatePaymentPlan(lead.id, { ...input(), validUntil: '2020-01-01' })
    if (!res.ok) throw new Error('create failed')
    expect((await getPublicPaymentPlan(res.data.token))?.expired).toBe(true)
    await expect(
      bookVisitFromPlan({ token: res.data.token, startsAt: new Date(Date.now() + 86_400_000), name: 'Ali', phone: '03001234567' })
    ).rejects.toMatchObject({ status: 410 })
  })
})
