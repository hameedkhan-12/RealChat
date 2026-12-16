import 'server-only'
import { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { resolvePlan, TRIAL_DAYS, type FeatureKey, type LimitKey, type PlanLimits, type PlanNotice, type PlanState, type PlanTier } from '@/lib/plans'

type Db = Prisma.TransactionClient | typeof client

const PLAN_SELECT = { plan: true, subscriptionStatus: true, trialEndsAt: true, currentPeriodEnd: true } as const

/** Trial end for a workspace created at `now`. */
export function trialEnd(now: Date = new Date()): Date {
  return new Date(now.getTime() + TRIAL_DAYS * 86_400_000)
}

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

export async function workspaceIdOf(domainId: string, db: Db = client): Promise<string> {
  const domain = await db.domain.findUniqueOrThrow({ where: { id: domainId }, select: { workspaceId: true } })
  return domain.workspaceId
}

export async function getPlanState(workspaceId: string, now: Date = new Date(), db: Db = client): Promise<PlanState> {
  const workspace = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: PLAN_SELECT })
  return resolvePlan(workspace, now)
}

/**
 * Current use of every limited resource. Seats count members and invites that
 * are still open, so an owner cannot invite past the limit and accept later.
 */
export async function getUsage(workspaceId: string, now: Date = new Date(), db: Db = client): Promise<PlanLimits> {
  const [websites, members, invites, aiReplies, whatsappNumbers] = await Promise.all([
    db.domain.count({ where: { workspaceId } }),
    db.workspaceMember.count({ where: { workspaceId } }),
    db.domainInvite.count({ where: { domain: { workspaceId }, acceptedAt: null, expiresAt: { gt: now } } }),
    db.aiUsageEvent.count({
      where: { domain: { workspaceId }, createdAt: { gte: monthStart(now) }, outcome: { in: ['replied', 'handoff'] } },
    }),
    db.whatsAppConfig.count({ where: { domain: { workspaceId }, isActive: true } }),
  ])
  return { websites, seats: members + invites, aiReplies, whatsappNumbers }
}

/** getUsage for many workspaces in one round trip (admin list). */
export async function getUsageMany(workspaceIds: string[], now: Date = new Date()): Promise<Map<string, PlanLimits>> {
  if (workspaceIds.length === 0) return new Map()
  const rows = await client.$queryRaw<
    { id: string; websites: bigint; members: bigint; invites: bigint; ai: bigint; wa: bigint }[]
  >(Prisma.sql`
    SELECT w."id",
      (SELECT count(*) FROM "Domain" d WHERE d."workspaceId" = w."id") AS websites,
      (SELECT count(*) FROM "WorkspaceMember" m WHERE m."workspaceId" = w."id") AS members,
      (SELECT count(*) FROM "DomainInvite" i JOIN "Domain" d ON d."id" = i."domainId"
        WHERE d."workspaceId" = w."id" AND i."acceptedAt" IS NULL AND i."expiresAt" > ${now}) AS invites,
      (SELECT count(*) FROM "AiUsageEvent" e JOIN "Domain" d ON d."id" = e."domainId"
        WHERE d."workspaceId" = w."id" AND e."createdAt" >= ${monthStart(now)} AND e."outcome" IN ('replied', 'handoff')) AS ai,
      (SELECT count(*) FROM "WhatsAppConfig" c JOIN "Domain" d ON d."id" = c."domainId"
        WHERE d."workspaceId" = w."id" AND c."isActive") AS wa
    FROM "Workspace" w
    WHERE w."id" = ANY(${workspaceIds}::uuid[])
  `)
  return new Map(
    rows.map((r) => [
      r.id,
      {
        websites: Number(r.websites),
        seats: Number(r.members) + Number(r.invites),
        aiReplies: Number(r.ai),
        whatsappNumbers: Number(r.wa),
      },
    ])
  )
}

/**
 * Throws 402 PLAN_LIMIT when adding `adding` more of `key` would pass the
 * plan's limit. Inside a transaction it first takes a per-workspace lock, so
 * two concurrent adds cannot both squeeze past the last free slot.
 */
export async function assertWithinLimit(
  workspaceId: string,
  key: LimitKey,
  options: { adding?: number; db?: Db; now?: Date } = {}
): Promise<void> {
  const db = options.db ?? client
  const now = options.now ?? new Date()
  if (db !== client) await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`plan:${workspaceId}`}))`
  const [state, usage] = await Promise.all([getPlanState(workspaceId, now, db), getUsage(workspaceId, now, db)])
  const max = state.plan.limits[key]
  const used = usage[key]
  if (used + (options.adding ?? 1) > max) {
    throw new HttpError(402, 'PLAN_LIMIT', { limit: key, used, max, lapsed: state.lapsed })
  }
}

export async function assertFeature(workspaceId: string, feature: FeatureKey, db: Db = client): Promise<void> {
  const state = await getPlanState(workspaceId, new Date(), db)
  if (!state.plan.features[feature]) throw new HttpError(402, 'PLAN_FEATURE', { feature, lapsed: state.lapsed })
}

/** For background jobs: does this website's plan include `feature` right now? */
export async function domainHasFeature(domainId: string, feature: FeatureKey, now: Date = new Date()): Promise<boolean> {
  const domain = await client.domain.findUnique({ where: { id: domainId }, select: { workspace: { select: PLAN_SELECT } } })
  return domain ? resolvePlan(domain.workspace, now).plan.features[feature] : false
}

/** AI replies still available this month for the website's workspace. Hot path: two queries. */
export async function aiRepliesLeft(domainId: string, now: Date = new Date()): Promise<number> {
  const domain = await client.domain.findUnique({
    where: { id: domainId },
    select: { workspaceId: true, workspace: { select: PLAN_SELECT } },
  })
  if (!domain) return 0
  const { plan } = resolvePlan(domain.workspace, now)
  if (!plan.features.aiAgent || plan.limits.aiReplies <= 0) return 0
  const used = await client.aiUsageEvent.count({
    where: {
      domain: { workspaceId: domain.workspaceId },
      createdAt: { gte: monthStart(now) },
      outcome: { in: ['replied', 'handoff'] },
    },
  })
  return Math.max(0, plan.limits.aiReplies - used)
}

export type BillingOverview = {
  workspace: { id: string; name: string }
  state: PlanState
  usage: PlanLimits
  pendingRequest: { id: string; plan: PlanTier; createdAt: Date } | null
}

/** Everything the Billing page shows for one workspace. */
export async function getBillingOverview(workspaceId: string, now: Date = new Date()): Promise<BillingOverview> {
  const [workspace, usage, pending] = await Promise.all([
    client.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { id: true, name: true, ...PLAN_SELECT } }),
    getUsage(workspaceId, now),
    client.planRequest.findFirst({
      where: { workspaceId, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, plan: true, createdAt: true },
    }),
  ])
  return {
    workspace: { id: workspace.id, name: workspace.name },
    state: resolvePlan(workspace, now),
    usage,
    pendingRequest: pending,
  }
}

/** Days before the trial ends that every page starts showing a reminder. */
export const TRIAL_REMINDER_DAYS = 7

/** What the shell's plan banner should say for a website's workspace, if anything. One query. */
export async function getPlanNotice(domainId: string, now: Date = new Date()): Promise<PlanNotice | null> {
  const domain = await client.domain.findUnique({ where: { id: domainId }, select: { workspace: { select: PLAN_SELECT } } })
  if (!domain) return null
  const state = resolvePlan(domain.workspace, now)
  if (state.lapsed) return { kind: 'lapsed', cancelled: state.status === 'CANCELED' }
  if (state.status === 'PAST_DUE') return { kind: 'past_due' }
  if (state.trialDaysLeft !== null && state.trialDaysLeft <= TRIAL_REMINDER_DAYS) return { kind: 'trial', daysLeft: state.trialDaysLeft }
  return null
}
