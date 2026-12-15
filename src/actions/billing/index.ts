'use server'

import { z } from 'zod'
import { client } from '@/lib/prisma'
import { action } from '@/lib/action'
import { requireDomainAccess } from '@/lib/auth'
import { HttpError } from '@/lib/errors'
import { getEnv } from '@/env'
import { escapeHtml, sendMail } from '@/lib/mail'
import { logger } from '@/lib/logger'
import { rateLimit } from '@/lib/rate-limit'
import { PAID_PLANS, PLANS, type PlanTier, type SubscriptionStatus } from '@/lib/plans'
import { getBillingOverview, getUsageMany, workspaceIdOf } from '@/server/billing'
import { requirePlatformAdmin } from '@/server/billing/admin'

const Id = z.string().uuid()

/** Any member: the plan, usage and pending request of the website's workspace. */
export const onGetBilling = async (domainId: string) =>
  action(async () => {
    const id = Id.parse(domainId)
    const { membership } = await requireDomainAccess(id, 'AGENT')
    const overview = await getBillingOverview(await workspaceIdOf(id))
    return { ...overview, canManage: membership.role === 'OWNER' }
  })

const RequestSchema = z.object({
  plan: z.enum(PAID_PLANS as [PlanTier, ...PlanTier[]]),
  note: z.string().trim().max(500).optional(),
})

/**
 * OWNER: asks to move to a paid plan. Until online payment exists, platform
 * admins get an email, collect payment (bank transfer, JazzCash, Easypaisa)
 * and switch the plan on /admin. One open request per workspace: a new one
 * replaces the plan of the open one.
 */
export const onRequestPlan = async (domainId: string, input: z.input<typeof RequestSchema>) =>
  action(async () => {
    const id = Id.parse(domainId)
    const { user } = await requireDomainAccess(id, 'OWNER')
    const data = RequestSchema.parse(input)
    const rl = await rateLimit(`plan-request:${id}`, 5, 3600)
    if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')
    const workspaceId = await workspaceIdOf(id)

    const request = await client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`plan-request:${workspaceId}`}))`
      const open = await tx.planRequest.findFirst({ where: { workspaceId, status: 'PENDING' }, select: { id: true } })
      const fields = { plan: data.plan, note: data.note || null, requestedByUserId: user.id }
      return open
        ? tx.planRequest.update({ where: { id: open.id }, data: fields, select: { id: true, plan: true, createdAt: true } })
        : tx.planRequest.create({ data: { workspaceId, ...fields }, select: { id: true, plan: true, createdAt: true } })
    })

    const admins = getEnv().PLATFORM_ADMIN_EMAILS
    if (admins.length) {
      const workspace = await client.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } })
      const name = workspace?.name ?? workspaceId
      const plan = PLANS[data.plan].name
      const link = `${getEnv().NEXT_PUBLIC_APP_URL}/admin`
      await sendMail({
        to: admins,
        subject: `Plan request: ${name} wants ${plan}`,
        text: `${name} asked for the ${plan} plan.\nRequested by: ${user.fullname} (${user.email ?? 'no email'})\n${data.note ? `Note: ${data.note}\n` : ''}\nSwitch the plan once payment is received: ${link}`,
        html: `<p><strong>${escapeHtml(name)}</strong> asked for the <strong>${escapeHtml(plan)}</strong> plan.</p><p>Requested by: ${escapeHtml(user.fullname)} (${escapeHtml(user.email ?? 'no email')})</p>${data.note ? `<p>Note: ${escapeHtml(data.note)}</p>` : ''}<p><a href="${link}">Open the admin page</a> to switch the plan once payment is received.</p>`,
      }).catch((error) => logger.error('plan request email failed', { workspaceId, error: String(error) }))
    }
    return { request }
  })

/* ============ PLATFORM ADMIN ============ */

/** Every workspace with its plan, usage and open request, newest first. */
export const onAdminListWorkspaces = async () =>
  action(async () => {
    await requirePlatformAdmin()
    const workspaces = await client.workspace.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: {
        id: true,
        name: true,
        createdAt: true,
        plan: true,
        subscriptionStatus: true,
        trialEndsAt: true,
        currentPeriodEnd: true,
        members: { where: { role: 'OWNER' }, take: 1, select: { user: { select: { fullname: true, email: true } } } },
        planRequests: { where: { status: 'PENDING' }, take: 1, orderBy: { createdAt: 'desc' }, select: { id: true, plan: true, note: true, createdAt: true } },
      },
    })
    const usage = await getUsageMany(workspaces.map((w) => w.id))
    const empty = { websites: 0, seats: 0, aiReplies: 0, whatsappNumbers: 0 }
    return workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      createdAt: w.createdAt,
      plan: w.plan,
      subscriptionStatus: w.subscriptionStatus,
      trialEndsAt: w.trialEndsAt,
      currentPeriodEnd: w.currentPeriodEnd,
      owner: w.members[0]?.user ?? null,
      pendingRequest: w.planRequests[0] ?? null,
      usage: usage.get(w.id) ?? empty,
    }))
  })

const SetPlanSchema = z.object({
  plan: z.enum(['TRIAL', 'STARTER', 'GROWTH', 'AGENCY']),
  status: z.enum(['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED']),
  /** ISO date; paid-until for ACTIVE, trial end for TRIALING. */
  until: z.string().datetime({ offset: true }).nullable().optional(),
})

/**
 * Platform admin: sets a workspace's plan, e.g. after a bank transfer. Closes
 * the open plan request. A payment gateway later calls the same update.
 */
export const onAdminSetPlan = async (workspaceId: string, input: z.input<typeof SetPlanSchema>) =>
  action(async () => {
    const admin = await requirePlatformAdmin()
    const id = Id.parse(workspaceId)
    const data = SetPlanSchema.parse(input)
    const until = data.until ? new Date(data.until) : null
    const status = data.status as SubscriptionStatus
    await client.$transaction([
      client.workspace.update({
        where: { id },
        data: {
          plan: data.plan,
          subscriptionStatus: status,
          ...(status === 'TRIALING' ? { trialEndsAt: until } : { currentPeriodEnd: until }),
        },
      }),
      client.planRequest.updateMany({
        where: { workspaceId: id, status: 'PENDING' },
        data: { status: 'DONE', handledAt: new Date() },
      }),
    ])
    logger.info('workspace plan changed', { workspaceId: id, plan: data.plan, status, by: admin.id })
    return { saved: true }
  })

/** Platform admin: closes a request without changing the plan. */
export const onAdminDismissRequest = async (requestId: string) =>
  action(async () => {
    await requirePlatformAdmin()
    const { count } = await client.planRequest.updateMany({
      where: { id: Id.parse(requestId), status: 'PENDING' },
      data: { status: 'DISMISSED', handledAt: new Date() },
    })
    if (!count) throw new HttpError(404, 'NOT_FOUND')
    return { dismissed: true }
  })
