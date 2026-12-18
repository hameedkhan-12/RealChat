import 'server-only'
import type { Prisma } from '@prisma/client'
import { Prisma as PrismaRuntime } from '@prisma/client'
import { client } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { normalizeWhatsAppId, WHATSAPP_TEMPLATES, type CommunicationChannel } from '@/lib/communications'
import { enqueueDelivery } from '@/server/communications/delivery-store'
import { nextDaytime } from '@/server/follow-ups/time'
import { resolvePlan } from '@/lib/plans'

type Db = Prisma.TransactionClient

const HOUR = 3_600_000
/** A claimed row is retried after this if the run dies mid-way. */
const LEASE_MS = 15 * 60_000
/** A conversation still going on postpones the next follow-up. */
const ACTIVE_CHAT_MS = 12 * HOUR
/** Sales team wrote recently: leave the lead to them for a day. */
const TEAM_ACTIVE_MS = 24 * HOUR
/** Never send a follow-up closer than this to the previous one. */
const MIN_GAP_MS = 12 * HOUR
/** Follow-ups that fell this far behind (cron down, settings changed) are dropped. */
const EXPIRE_AFTER_LAST_MS = 72 * HOUR

const OPEN_STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED'] as const

/**
 * Starts automatic follow-ups for a new lead when the workspace has them on.
 * Runs in the lead's transaction; idempotent per lead.
 */
export async function enrollLeadInNurture(db: Db, lead: { id: string; domainId: string; createdAt: Date }) {
  const bot = await db.chatBot.findUnique({
    where: { domainId: lead.domainId },
    select: {
      followUpsEnabled: true,
      followUpDelaysHours: true,
      domain: { select: { workspace: { select: { plan: true, subscriptionStatus: true, trialEndsAt: true, currentPeriodEnd: true } } } },
    },
  })
  if (!bot?.followUpsEnabled) return
  if (!resolvePlan(bot.domain.workspace, lead.createdAt).plan.features.followUps) return
  const first = bot.followUpDelaysHours[0]
  if (first == null) return
  await db.leadNurture.createMany({
    data: [{ domainId: lead.domainId, leadId: lead.id, nextAt: new Date(lead.createdAt.getTime() + first * HOUR) }],
    skipDuplicates: true,
  })
}

/** Stops a lead's follow-ups (a person asked, or the team decided). */
export async function stopLeadNurture(domainId: string, leadId: string, reason = 'manual') {
  const { count } = await client.leadNurture.updateMany({
    where: { domainId, leadId, status: 'ACTIVE' },
    data: { status: 'STOPPED', stopReason: reason, nextAt: null },
  })
  return count > 0
}

async function claimDue(now: Date, limit: number): Promise<string[]> {
  const nowSql = PrismaRuntime.sql`${now.toISOString()}::timestamp`
  const leaseSql = PrismaRuntime.sql`${new Date(now.getTime() + LEASE_MS).toISOString()}::timestamp`
  const rows = await client.$queryRaw<{ id: string }[]>(PrismaRuntime.sql`
    UPDATE "LeadNurture" AS n
    SET "nextAt" = ${leaseSql}, "updatedAt" = ${nowSql}
    WHERE n."id" IN (
      SELECT c."id" FROM "LeadNurture" c
      WHERE c."status" = 'ACTIVE'::"NurtureStatus" AND c."nextAt" <= ${nowSql}
      ORDER BY c."nextAt" ASC, c."id" ASC
      LIMIT ${Math.min(Math.max(limit, 1), 200)}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING n."id"
  `)
  return rows.map((r) => r.id)
}

export type NurtureRunResult = { claimed: number; sent: number; deferred: number; stopped: number; completed: number }

type Outcome = 'sent' | 'deferred' | 'stopped' | 'completed'

/**
 * Sends due follow-ups through the delivery outbox (WhatsApp template when the
 * lead has a phone and the workspace a number, else email). Each lead is
 * checked first: moved on, booked, replied, the team is talking, night time.
 * Safe to run from concurrent cron passes.
 */
export async function runLeadNurture(input: { now?: Date; limit?: number } = {}): Promise<NurtureRunResult> {
  const now = input.now ?? new Date()
  const ids = await claimDue(now, input.limit ?? 50)
  const result: NurtureRunResult = { claimed: ids.length, sent: 0, deferred: 0, stopped: 0, completed: 0 }
  for (const id of ids) {
    try {
      result[await client.$transaction((tx) => processOne(tx, id, now))] += 1
    } catch (error) {
      // The lease expires and the row is tried again on a later pass.
      logger.error('lead follow-up failed', { nurtureId: id, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return result
}

async function processOne(tx: Db, id: string, now: Date): Promise<Outcome> {
  const nurture = await tx.leadNurture.findUniqueOrThrow({
    where: { id },
    select: {
      id: true,
      step: true,
      lastSentAt: true,
      domainId: true,
      lead: {
        select: {
          id: true,
          status: true,
          createdAt: true,
          roomId: true,
          customerId: true,
          customer: { select: { email: true, phone: true, optedOutAt: true } },
        },
      },
      domain: {
        select: {
          timezone: true,
          chatBot: { select: { followUpsEnabled: true, followUpDelaysHours: true } },
          workspace: { select: { plan: true, subscriptionStatus: true, trialEndsAt: true, currentPeriodEnd: true } },
          whatsAppConfigs: { where: { isActive: true }, select: { id: true }, take: 1 },
          whatsAppTemplates: {
            where: { name: WHATSAPP_TEMPLATES.LEAD_NURTURE.name, status: 'APPROVED' },
            select: { id: true },
            take: 1,
          },
        },
      },
    },
  })
  const { lead, domain } = nurture
  const delays = domain.chatBot?.followUpDelaysHours ?? []

  const stop = async (reason: string): Promise<Outcome> => {
    await tx.leadNurture.update({ where: { id }, data: { status: 'STOPPED', stopReason: reason, nextAt: null } })
    return 'stopped'
  }
  const defer = async (until: Date): Promise<Outcome> => {
    await tx.leadNurture.update({ where: { id }, data: { nextAt: until } })
    return 'deferred'
  }

  if (!domain.chatBot?.followUpsEnabled) return stop('disabled')
  if (!resolvePlan(domain.workspace, now).plan.features.followUps) return stop('plan')
  if (!(OPEN_STATUSES as readonly string[]).includes(lead.status)) return stop('progressed')
  if (lead.customer.optedOutAt) return stop('opted_out')
  if (nurture.step >= delays.length) {
    await tx.leadNurture.update({ where: { id }, data: { status: 'COMPLETED', nextAt: null } })
    return 'completed'
  }
  if (now.getTime() > lead.createdAt.getTime() + (delays[delays.length - 1] * HOUR + EXPIRE_AFTER_LAST_MS)) {
    return stop('expired')
  }

  const booked = await tx.booking.count({
    where: { domainId: nurture.domainId, customerId: lead.customerId, status: 'CONFIRMED', createdAt: { gte: lead.createdAt } },
  })
  if (booked) return stop('booked')

  // Any channel counts: a website lead may answer a WhatsApp follow-up.
  const rooms = { chatRoom: { customerId: lead.customerId, domainId: nurture.domainId } }
  const [lastVisitor, lastTeam] = await Promise.all([
    tx.chatMessage.findFirst({
      where: { ...rooms, senderType: 'VISITOR' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
    tx.chatMessage.findFirst({
      where: { ...rooms, senderType: 'AGENT' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
  ])
  if (nurture.lastSentAt && lastVisitor && lastVisitor.createdAt > nurture.lastSentAt) return stop('replied')
  if (lastVisitor && now.getTime() - lastVisitor.createdAt.getTime() < ACTIVE_CHAT_MS) {
    return defer(new Date(lastVisitor.createdAt.getTime() + ACTIVE_CHAT_MS))
  }
  if (lastTeam && now.getTime() - lastTeam.createdAt.getTime() < TEAM_ACTIVE_MS) {
    return defer(new Date(lastTeam.createdAt.getTime() + TEAM_ACTIVE_MS))
  }

  const daytime = nextDaytime(now, domain.timezone || 'UTC')
  if (daytime > now) return defer(daytime)

  const phone = normalizeWhatsAppId(lead.customer.phone)
  const email = lead.customer.email?.trim() || null
  // WhatsApp needs a connected number and the approved template; else email.
  const whatsappReady = domain.whatsAppConfigs.length > 0 && domain.whatsAppTemplates.length > 0
  const channel: CommunicationChannel | null = phone && whatsappReady ? 'WHATSAPP' : email ? 'EMAIL' : null
  if (!channel) return stop('no_contact')

  const step = nurture.step + 1
  await enqueueDelivery(tx, {
    domainId: nurture.domainId,
    channel,
    eventType: 'LEAD_NURTURE',
    recipient: channel === 'WHATSAPP' ? phone! : email!,
    templateKey: `lead-follow-up-${step}`,
    idempotencyKey: `nurture:${lead.id}:${step}`,
    leadId: lead.id,
    roomId: lead.roomId,
    metadata: { step },
  })
  await tx.leadActivity.create({
    data: {
      leadId: lead.id,
      domainId: nurture.domainId,
      type: 'NOTE_ADDED',
      metadata: { autoFollowUp: step, channel },
    },
  })

  const nextDelay = delays[step]
  await tx.leadNurture.update({
    where: { id },
    data:
      nextDelay == null
        ? { step, lastSentAt: now, status: 'COMPLETED', nextAt: null }
        : {
            step,
            lastSentAt: now,
            nextAt: new Date(Math.max(lead.createdAt.getTime() + nextDelay * HOUR, now.getTime() + MIN_GAP_MS)),
          },
  })
  return 'sent'
}
