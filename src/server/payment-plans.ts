import 'server-only'
import crypto from 'node:crypto'
import { after } from 'next/server'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { escapeHtml, sendMail } from '@/lib/mail'
import { getEnv } from '@/env'
import { assertFeature, domainHasFeature, workspaceIdOf } from '@/server/billing'
import { bookVisit } from '@/server/booking'
import {
  InstallmentRowSchema,
  formatMoney,
  type InstallmentRow,
  type PaymentPlanData,
} from '@/lib/payment-plans'

/** A view is written to the lead's activity at most this often. */
export const VIEW_LOG_INTERVAL_MS = 30 * 60_000

/** 128 random bits, URL-safe: the link itself is the only key to the page. */
export function newPlanToken(): string {
  return crypto.randomBytes(16).toString('base64url')
}

const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/
export function isPlanToken(value: string): boolean {
  return TOKEN_RE.test(value)
}

export function planUrl(token: string): string {
  const base = (getEnv().NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '')
  return `${base}/plan/${token}`
}

/** Stored rows are re-validated on read, so a bad row never breaks the page. */
function readInstallments(value: Prisma.JsonValue): InstallmentRow[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((v) => {
    const r = InstallmentRowSchema.safeParse(v)
    return r.success ? [r.data] : []
  })
}

function endOfDayUtc(isoDate: string): Date {
  return new Date(`${isoDate}T23:59:59.999Z`)
}

// ---------------------------------------------------------------------------
// Team side (callers have already checked access to the lead's domain)
// ---------------------------------------------------------------------------

export type PaymentPlanSummary = {
  id: string
  token: string
  url: string
  title: string
  unitDetails: string | null
  currency: string
  totalPrice: number
  installments: InstallmentRow[]
  note: string | null
  validUntil: string | null
  status: 'ACTIVE' | 'REVOKED'
  viewCount: number
  firstViewedAt: string | null
  lastViewedAt: string | null
  visitBookedAt: string | null
  createdAt: string
  project: { id: string; name: string } | null
  createdBy: { id: string; fullname: string } | null
}

const summarySelect = {
  id: true,
  token: true,
  title: true,
  unitDetails: true,
  currency: true,
  totalPrice: true,
  installments: true,
  note: true,
  validUntil: true,
  status: true,
  viewCount: true,
  firstViewedAt: true,
  lastViewedAt: true,
  visitBookedAt: true,
  createdAt: true,
  project: { select: { id: true, name: true } },
  createdBy: { select: { id: true, fullname: true } },
} satisfies Prisma.PaymentPlanSelect

function toSummary(p: Prisma.PaymentPlanGetPayload<{ select: typeof summarySelect }>): PaymentPlanSummary {
  return {
    id: p.id,
    token: p.token,
    url: planUrl(p.token),
    title: p.title,
    unitDetails: p.unitDetails,
    currency: p.currency,
    totalPrice: Number(p.totalPrice),
    installments: readInstallments(p.installments),
    note: p.note,
    validUntil: p.validUntil?.toISOString() ?? null,
    status: p.status,
    viewCount: p.viewCount,
    firstViewedAt: p.firstViewedAt?.toISOString() ?? null,
    lastViewedAt: p.lastViewedAt?.toISOString() ?? null,
    visitBookedAt: p.visitBookedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
    project: p.project,
    createdBy: p.createdBy,
  }
}

export async function listPaymentPlans(domainId: string, leadId: string): Promise<PaymentPlanSummary[]> {
  const rows = await client.paymentPlan.findMany({
    where: { domainId, leadId },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: summarySelect,
  })
  return rows.map(toSummary)
}

/** Everything the lead page's payment-plan card needs, keyed by the customer (the lead page's id). */
export async function getPaymentPlanPanel(domainId: string, customerId: string) {
  const [plans, projects, enabled] = await Promise.all([
    client.paymentPlan.findMany({
      where: { domainId, lead: { customerId } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: summarySelect,
    }),
    client.realEstateProject.findMany({
      where: { domainId, status: { not: 'ARCHIVED' } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, priceFrom: true },
      take: 200,
    }),
    domainHasFeature(domainId, 'paymentPlans'),
  ])
  return { plans: plans.map(toSummary), projects, enabled }
}

export async function createPaymentPlan(input: {
  domainId: string
  leadId: string
  userId: string
  data: PaymentPlanData
}): Promise<PaymentPlanSummary> {
  const { domainId, leadId, userId, data } = input
  await assertFeature(await workspaceIdOf(domainId), 'paymentPlans')

  const lead = await client.lead.findFirst({ where: { id: leadId, domainId }, select: { id: true, projectId: true } })
  if (!lead) throw new HttpError(404, 'LEAD_NOT_FOUND')
  const projectId = data.projectId === undefined ? lead.projectId : data.projectId
  if (projectId) {
    const project = await client.realEstateProject.findFirst({ where: { id: projectId, domainId }, select: { id: true } })
    if (!project) throw new HttpError(400, 'PROJECT_NOT_FOUND')
  }

  const plan = await client.$transaction(async (tx) => {
    const created = await tx.paymentPlan.create({
      data: {
        domainId,
        leadId,
        projectId: projectId ?? null,
        createdByUserId: userId,
        token: newPlanToken(),
        title: data.title,
        unitDetails: data.unitDetails || null,
        currency: data.currency,
        totalPrice: BigInt(data.totalPrice),
        installments: data.installments,
        note: data.note || null,
        validUntil: data.validUntil ? endOfDayUtc(data.validUntil) : null,
      },
      select: summarySelect,
    })
    await tx.leadActivity.create({
      data: {
        domainId,
        leadId,
        actorUserId: userId,
        type: 'PAYMENT_PLAN_CREATED',
        note: `${created.title}: ${formatMoney(data.totalPrice, data.currency)}`,
        metadata: { paymentPlanId: created.id },
      },
    })
    return created
  })
  return toSummary(plan)
}

export async function revokePaymentPlan(input: { domainId: string; planId: string; userId: string }): Promise<void> {
  const plan = await client.paymentPlan.findFirst({
    where: { id: input.planId, domainId: input.domainId },
    select: { id: true, leadId: true, status: true, title: true },
  })
  if (!plan) throw new HttpError(404, 'PAYMENT_PLAN_NOT_FOUND')
  if (plan.status === 'REVOKED') return
  await client.$transaction([
    client.paymentPlan.update({ where: { id: plan.id }, data: { status: 'REVOKED' } }),
    client.leadActivity.create({
      data: {
        domainId: input.domainId,
        leadId: plan.leadId,
        actorUserId: input.userId,
        type: 'PAYMENT_PLAN_REVOKED',
        note: plan.title,
        metadata: { paymentPlanId: plan.id },
      },
    }),
  ])
}

// ---------------------------------------------------------------------------
// Buyer side (public, by token)
// ---------------------------------------------------------------------------

export type PublicPaymentPlan = {
  token: string
  title: string
  unitDetails: string | null
  currency: string
  totalPrice: number
  installments: InstallmentRow[]
  note: string | null
  validUntil: string | null
  expired: boolean
  visitBooked: boolean
  buyerFirstName: string | null
  agentName: string | null
  company: { name: string; icon: string | null; timezone: string }
  project: { name: string; city: string | null; location: string | null; description: string | null } | null
  /** The project's approvals, so a buyer abroad can check them before paying. */
  approvals: { title: string; authority: string; reference: string | null; verifyUrl: string | null }[]
}

/** The page's data, or null for an unknown or withdrawn link (both look the same). */
export async function getPublicPaymentPlan(token: string, now: Date = new Date()): Promise<PublicPaymentPlan | null> {
  if (!isPlanToken(token)) return null
  const p = await client.paymentPlan.findUnique({
    where: { token },
    select: {
      token: true,
      title: true,
      unitDetails: true,
      currency: true,
      totalPrice: true,
      installments: true,
      note: true,
      validUntil: true,
      status: true,
      visitBookedAt: true,
      domain: { select: { name: true, icon: true, timezone: true } },
      project: {
        select: {
          name: true,
          city: true,
          location: true,
          description: true,
          approvals: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], select: { title: true, authority: true, reference: true, verifyUrl: true } },
        },
      },
      createdBy: { select: { fullname: true } },
      lead: { select: { customer: { select: { name: true } }, assignedTo: { select: { fullname: true } } } },
    },
  })
  if (!p || p.status !== 'ACTIVE') return null
  const firstName = (full: string | null | undefined) => full?.trim().split(/\s+/)[0] || null
  return {
    token: p.token,
    title: p.title,
    unitDetails: p.unitDetails,
    currency: p.currency,
    totalPrice: Number(p.totalPrice),
    installments: readInstallments(p.installments),
    note: p.note,
    validUntil: p.validUntil?.toISOString() ?? null,
    expired: Boolean(p.validUntil && p.validUntil < now),
    visitBooked: Boolean(p.visitBookedAt),
    buyerFirstName: firstName(p.lead.customer.name),
    agentName: p.lead.assignedTo?.fullname ?? p.createdBy?.fullname ?? null,
    company: { name: p.domain.name, icon: p.domain.icon, timezone: p.domain.timezone },
    project: p.project && { name: p.project.name, city: p.project.city, location: p.project.location, description: p.project.description },
    approvals: p.project?.approvals ?? [],
  }
}

/**
 * Counts one real open (the caller filters crawlers). Every open bumps the
 * counters; the lead's activity gets an entry at most every 30 minutes, and
 * the first open emails the lead's owner (or the website's notification list).
 */
export async function recordPaymentPlanView(token: string, now: Date = new Date()): Promise<{ counted: boolean }> {
  if (!isPlanToken(token)) return { counted: false }
  const plan = await client.paymentPlan.findUnique({
    where: { token },
    select: { id: true, status: true, domainId: true, leadId: true, title: true, firstViewedAt: true },
  })
  if (!plan || plan.status !== 'ACTIVE') return { counted: false }

  const updated = await client.paymentPlan.update({
    where: { id: plan.id },
    data: { viewCount: { increment: 1 }, lastViewedAt: now, firstViewedAt: plan.firstViewedAt ?? now },
    select: { viewCount: true },
  })

  // Claim the right to log this view; only one concurrent request wins.
  const claim = await client.paymentPlan.updateMany({
    where: {
      id: plan.id,
      OR: [{ viewLoggedAt: null }, { viewLoggedAt: { lt: new Date(now.getTime() - VIEW_LOG_INTERVAL_MS) } }],
    },
    data: { viewLoggedAt: now },
  })
  if (claim.count === 1) {
    const first = updated.viewCount === 1
    await client.leadActivity.create({
      data: {
        domainId: plan.domainId,
        leadId: plan.leadId,
        type: 'PAYMENT_PLAN_VIEWED',
        note: first ? `Opened "${plan.title}" for the first time` : `Opened "${plan.title}" again (${updated.viewCount} opens)`,
        metadata: { paymentPlanId: plan.id, viewCount: updated.viewCount },
      },
    })
    if (first) {
      const notify = () =>
        notifyFirstOpen(plan.id).catch((e) => logger.warn('payment plan open email failed', { planId: plan.id, error: String(e) }))
      // Email after the response, so the buyer's page never waits on SMTP.
      try {
        after(notify)
      } catch {
        await notify() // not inside a request (scripts, tests)
      }
    }
  }
  return { counted: true }
}

async function notifyFirstOpen(planId: string): Promise<void> {
  const p = await client.paymentPlan.findUnique({
    where: { id: planId },
    select: {
      title: true,
      leadId: true,
      domain: { select: { name: true, notificationEmails: true } },
      lead: {
        select: {
          customerId: true,
          customer: { select: { name: true, phone: true, email: true } },
          assignedTo: { select: { email: true } },
        },
      },
    },
  })
  if (!p) return
  const to = p.lead.assignedTo?.email ? [p.lead.assignedTo.email] : p.domain.notificationEmails
  if (to.length === 0) return
  const buyer = p.lead.customer.name || p.lead.customer.phone || p.lead.customer.email || 'A buyer'
  const base = (getEnv().NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '')
  const leadUrl = `${base}/leads/${p.lead.customerId}`
  await sendMail({
    to,
    subject: `${buyer} just opened their payment plan`,
    text: `${buyer} opened "${p.title}" (${p.domain.name}). This is a good moment to call.\n\nLead: ${leadUrl}`,
    html: `<p><strong>${escapeHtml(buyer)}</strong> opened <strong>${escapeHtml(p.title)}</strong> (${escapeHtml(p.domain.name)}).</p><p>This is a good moment to call.</p><p><a href="${escapeHtml(leadUrl)}">Open the lead</a></p>`,
  })
}

/** Plan by token for the booking routes: active, not expired, with what booking needs. */
export async function requireBookablePlan(token: string, now: Date = new Date()) {
  if (!isPlanToken(token)) throw new HttpError(404, 'NOT_FOUND')
  const p = await client.paymentPlan.findUnique({
    where: { token },
    select: {
      id: true,
      status: true,
      validUntil: true,
      domainId: true,
      leadId: true,
      title: true,
      lead: { select: { roomId: true, customerId: true, customer: { select: { name: true, email: true, phone: true } } } },
      domain: {
        select: { slotMinutes: true, bufferMinutes: true, minNoticeHours: true, maxDaysAhead: true, timezone: true, videoVisitsEnabled: true },
      },
    },
  })
  if (!p || p.status !== 'ACTIVE') throw new HttpError(404, 'NOT_FOUND')
  if (p.validUntil && p.validUntil < now) throw new HttpError(410, 'PLAN_EXPIRED')
  return p
}

export async function bookVisitFromPlan(input: {
  token: string
  startsAt: Date
  name: string
  phone: string
  email?: string | null
  visitorTimezone?: string | null
  mode?: 'SITE' | 'VIDEO'
}) {
  const plan = await requireBookablePlan(input.token)
  const { booking } = await bookVisit({
    domainId: plan.domainId,
    roomId: plan.lead.roomId,
    customerId: plan.lead.customerId,
    startsAt: input.startsAt,
    name: input.name,
    phone: input.phone,
    email: input.email || null,
    visitorTimezone: input.visitorTimezone ?? null,
    mode: input.mode,
  })
  await client.$transaction([
    client.paymentPlan.update({ where: { id: plan.id }, data: { visitBookedAt: new Date() } }),
    client.leadActivity.create({
      data: {
        domainId: plan.domainId,
        leadId: plan.leadId,
        type: 'PAYMENT_PLAN_VISIT_BOOKED',
        note: `Booked a ${booking.mode === 'VIDEO' ? 'video call' : 'visit'} from "${plan.title}"`,
        metadata: { paymentPlanId: plan.id, bookingId: booking.id, startsAt: booking.startsAt.toISOString() },
      },
    }),
  ])
  return { bookingId: booking.id, startsAt: booking.startsAt }
}
