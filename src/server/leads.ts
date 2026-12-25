import { enrollLeadInNurture } from '@/server/follow-ups/nurture'
import { emitWebhookEvent } from '@/server/webhooks/emit'
import { repeatBuyerOwner } from '@/server/duplicates'
import { leadSnapshot } from '@/server/webhooks/payloads'
import { randomUUID } from 'crypto'
import type { Prisma, LeadStatus, DomainMemberRole } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { logger } from '@/lib/logger'
import { sendMail as defaultSendMail, type MailInput } from '@/lib/mail'
import {
  LEAD_STAGES,
  LEAD_STAGE_LABELS,
  LEAD_STAGE_TRANSITIONS,
  OWNER_REOPEN_TARGETS,
  isTerminalLeadStatus,
} from '@/lib/lead-stages'
import {
  ensureLeadAttribution,
  recordLeadCaptured,
  recordStageEvent,
} from '@/server/attribution'
import { enqueueBusinessNotifications } from '@/server/communications/communication.service'

export { LEAD_STAGES, LEAD_STAGE_LABELS, LEAD_STAGE_TRANSITIONS, OWNER_REOPEN_TARGETS, isTerminalLeadStatus }

export function assertLeadTransition(from: LeadStatus, to: LeadStatus, role: DomainMemberRole): void {
  if (from === to) return
  if (LEAD_STAGE_TRANSITIONS[from].includes(to)) return
  if (isTerminalLeadStatus(from) && role === 'OWNER' && OWNER_REOPEN_TARGETS.includes(to)) {
    return
  }
  throw new HttpError(409, 'INVALID_LEAD_TRANSITION')
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002')
}

type LeadDb = Prisma.TransactionClient

/**
 * Notification rows are created in the same transaction as the lead itself.
 * Provider delivery happens later, so an SMTP/WhatsApp outage can never roll
 * back lead capture or break the questionnaire.
 */
async function enqueueLeadNotifications(
  db: LeadDb,
  input: { domainId: string; leadId: string; roomId: string; email: string | null; phone: string | null }
) {
  await enqueueBusinessNotifications(db, {
    domainId: input.domainId,
    eventType: 'LEAD_CREATED',
    leadId: input.leadId,
    roomId: input.roomId,
  })
  if (input.email || input.phone) {
    await enqueueBusinessNotifications(db, {
      domainId: input.domainId,
      eventType: 'VISITOR_CONFIRMATION',
      leadId: input.leadId,
      roomId: input.roomId,
      emailRecipient: input.email,
      whatsappRecipient: input.phone,
    })
  }
}

/**
 * Create the one Lead row for a conversation once the visitor has provided a
 * usable contact channel. Idempotent by the unique roomId. Safe to call after
 * every flow answer and after completion.
 */
export async function ensureLeadForRoom(db: LeadDb, roomId: string) {
  const room = await db.chatRoom.findUnique({
    where: { id: roomId },
    select: {
      id: true,
      domainId: true,
      customerId: true,
      projectId: true,
      assignedToUserId: true,
      customer: { select: { email: true, phone: true } },
    },
  })
  if (!room) return null

  const hasContact =
    Boolean(room.customer.email?.trim()) || Boolean(room.customer.phone?.trim())
  if (!hasContact) return null

  const existing = await db.lead.findUnique({ where: { roomId } })
  if (existing) {
    // Older leads may predate attribution/event capture; both helpers are
    // idempotent and never overwrite the lead's first touch.
    await ensureLeadAttribution(db, existing)
    await recordLeadCaptured(db, existing)
    await enqueueLeadNotifications(db, {
      domainId: room.domainId,
      leadId: existing.id,
      roomId: room.id,
      email: room.customer.email,
      phone: room.customer.phone,
    })
    // Keep the project association current if the visitor selects one after
    // the first contact answer was captured.
    if (room.projectId && !existing.projectId) {
      return db.lead.update({
        where: { id: existing.id },
        data: { projectId: room.projectId },
      })
    }
    return existing
  }

  // The same buyer may already be a lead (another chat, WhatsApp, an import).
  const repeat = await repeatBuyerOwner(db, {
    domainId: room.domainId,
    customerId: room.customerId,
    phone: room.customer.phone,
    email: room.customer.email,
    roomId: room.id,
  })
  const assignedToUserId = room.assignedToUserId ?? repeat.assignTo

  try {
    const lead = await db.lead.create({
      data: {
        domainId: room.domainId,
        customerId: room.customerId,
        roomId: room.id,
        projectId: room.projectId,
        status: 'NEW',
        assignedToUserId,
      },
    })
    await db.leadStageHistory.create({
      data: {
        leadId: lead.id,
        domainId: room.domainId,
        fromStatus: null,
        toStatus: 'NEW',
      },
    })
    await db.leadActivity.create({
      data: {
        leadId: lead.id,
        domainId: room.domainId,
        type: 'LEAD_CREATED',
        metadata: { roomId: room.id },
      },
    })
    if (repeat.match) {
      const found = await db.leadActivity.create({
        data: {
          leadId: lead.id,
          domainId: room.domainId,
          type: 'DUPLICATE_FOUND',
          metadata: {
            leadId: repeat.match.leadId,
            customerId: repeat.match.customerId,
            matchedBy: repeat.match.matchedBy,
            assignedToUserId: !room.assignedToUserId && repeat.assignTo ? repeat.assignTo : null,
          },
        },
        select: { id: true },
      })
      if (!room.assignedToUserId && repeat.assignTo) {
        // Tell the agent their buyer is back.
        const agent = await db.user.findUnique({ where: { id: repeat.assignTo }, select: { email: true } })
        await enqueueBusinessNotifications(db, {
          domainId: room.domainId,
          eventType: 'LEAD_ASSIGNED',
          leadId: lead.id,
          roomId: room.id,
          occurrenceKey: found.id,
          emailRecipient: agent?.email,
        })
      }
    }
    // Same transaction as the business operation, and idempotent by leadId /
    // dedupeKey. Attribution is captured from the existing ChatRoom fields.
    await ensureLeadAttribution(db, lead)
    await recordLeadCaptured(db, lead)
    await enqueueLeadNotifications(db, {
      domainId: room.domainId,
      leadId: lead.id,
      roomId: room.id,
      email: room.customer.email,
      phone: room.customer.phone,
    })
    await enrollLeadInNurture(db, lead)
    await emitWebhookEvent(db, {
      domainId: room.domainId,
      type: 'lead.created',
      occurrenceKey: lead.id,
      build: () => leadSnapshot(db, lead.id),
    })
    return lead
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const raced = await db.lead.findUnique({ where: { roomId } })
      if (raced) {
        await ensureLeadAttribution(db, raced)
        await recordLeadCaptured(db, raced)
        await enqueueLeadNotifications(db, {
          domainId: room.domainId,
          leadId: raced.id,
          roomId: room.id,
          email: room.customer.email,
          phone: room.customer.phone,
        })
      }
      return raced
    }
    throw error
  }
}

/** Convenience wrapper for callers outside an existing transaction. */
export async function ensureLeadForRoomStandalone(roomId: string) {
  return client.$transaction((tx) => ensureLeadForRoom(tx, roomId))
}

export type ChangeLeadStatusInput = {
  leadId: string
  domainId: string
  actorUserId: string
  role: DomainMemberRole
  status: LeadStatus
  note?: string | null
  lostReason?: string | null
}

/**
 * Apply a validated stage transition and record both the immutable stage
 * history and the sales activity feed. Repeating the current status is a no-op
 * that never creates a second history entry.
 */
export async function changeLeadStatus(input: ChangeLeadStatusInput) {
  return client.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, domainId: input.domainId },
      select: {
        id: true,
        status: true,
        convertedAt: true,
        lostReason: true,
        roomId: true,
        projectId: true,
      },
    })
    if (!lead) throw new HttpError(404, 'LEAD_NOT_FOUND')

    if (lead.status === input.status) {
      return { lead, changed: false as const }
    }

    assertLeadTransition(lead.status, input.status, input.role)

    const now = new Date()
    const reopening = isTerminalLeadStatus(lead.status) && !isTerminalLeadStatus(input.status)

    const updated = await tx.lead.update({
      where: { id: lead.id },
      data: {
        status: input.status,
        ...(input.status === 'CONVERTED' ? { convertedAt: now } : {}),
        ...(input.status === 'LOST'
          ? { lostReason: input.lostReason?.trim() || lead.lostReason || null }
          : {}),
        ...(reopening ? { convertedAt: null, lostReason: null } : {}),
      },
    })

    const history = await tx.leadStageHistory.create({
      data: {
        leadId: lead.id,
        domainId: input.domainId,
        fromStatus: lead.status,
        toStatus: input.status,
        changedById: input.actorUserId,
        note: input.note?.trim() || null,
      },
      select: { id: true },
    })

    await recordStageEvent(tx, {
      historyId: history.id,
      leadId: lead.id,
      domainId: input.domainId,
      roomId: lead.roomId,
      projectId: lead.projectId,
      toStatus: input.status,
      occurredAt: now,
    })

    await tx.leadActivity.create({
      data: {
        leadId: lead.id,
        domainId: input.domainId,
        actorUserId: input.actorUserId,
        type: 'STATUS_CHANGED',
        note: input.note?.trim() || null,
        metadata: { fromStatus: lead.status, toStatus: input.status },
      },
    })

    await emitWebhookEvent(tx, {
      domainId: input.domainId,
      type: 'lead.status_changed',
      occurrenceKey: history.id,
      build: async () => {
        const snapshot = await leadSnapshot(tx, lead.id)
        return snapshot && { ...snapshot, change: { from: lead.status, to: input.status, note: input.note?.trim() || null } }
      },
    })

    return { lead: updated, changed: true as const }
  })
}

export type CreateFollowUpInput = {
  leadId: string
  domainId: string
  assignedToUserId: string
  title: string
  description?: string | null
  dueAt: Date
  actorUserId: string
}

export async function createLeadFollowUp(input: CreateFollowUpInput) {
  return client.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, domainId: input.domainId },
      select: { id: true },
    })
    if (!lead) throw new HttpError(404, 'LEAD_NOT_FOUND')

    const followUp = await tx.leadFollowUp.create({
      data: {
        domainId: input.domainId,
        leadId: lead.id,
        assignedToUserId: input.assignedToUserId,
        title: input.title,
        description: input.description?.trim() || null,
        dueAt: input.dueAt,
        status: 'PENDING',
      },
    })

    await tx.leadActivity.create({
      data: {
        leadId: lead.id,
        domainId: input.domainId,
        actorUserId: input.actorUserId,
        type: 'FOLLOW_UP_CREATED',
        note: input.title,
        metadata: {
          followUpId: followUp.id,
          assignedToUserId: input.assignedToUserId,
          dueAt: input.dueAt.toISOString(),
        },
      },
    })

    return followUp
  })
}

async function loadFollowUpForWrite(
  tx: Prisma.TransactionClient,
  followUpId: string,
  domainId: string
) {
  const followUp = await tx.leadFollowUp.findFirst({
    where: { id: followUpId, domainId },
    select: {
      id: true,
      leadId: true,
      domainId: true,
      assignedToUserId: true,
      status: true,
      title: true,
    },
  })
  if (!followUp) throw new HttpError(404, 'FOLLOW_UP_NOT_FOUND')
  return followUp
}

export async function completeLeadFollowUp(input: {
  followUpId: string
  domainId: string
  actorUserId: string
  role: DomainMemberRole
}) {
  return client.$transaction(async (tx) => {
    const followUp = await loadFollowUpForWrite(tx, input.followUpId, input.domainId)
    if (input.role !== 'OWNER' && followUp.assignedToUserId !== input.actorUserId) {
      throw new HttpError(403, 'NOT_FOLLOW_UP_OWNER')
    }
    if (followUp.status === 'COMPLETED') {
      return { followUp, changed: false as const }
    }
    if (followUp.status === 'CANCELLED') {
      throw new HttpError(409, 'FOLLOW_UP_CANCELLED')
    }

    const now = new Date()
    const updated = await tx.leadFollowUp.update({
      where: { id: followUp.id },
      data: { status: 'COMPLETED', completedAt: now },
    })
    await tx.leadActivity.create({
      data: {
        leadId: followUp.leadId,
        domainId: input.domainId,
        actorUserId: input.actorUserId,
        type: 'FOLLOW_UP_COMPLETED',
        note: followUp.title,
        metadata: { followUpId: followUp.id },
      },
    })
    return { followUp: updated, changed: true as const }
  })
}

export async function cancelLeadFollowUp(input: {
  followUpId: string
  domainId: string
  actorUserId: string
  role: DomainMemberRole
}) {
  return client.$transaction(async (tx) => {
    const followUp = await loadFollowUpForWrite(tx, input.followUpId, input.domainId)
    if (input.role !== 'OWNER' && followUp.assignedToUserId !== input.actorUserId) {
      throw new HttpError(403, 'NOT_FOLLOW_UP_OWNER')
    }
    if (followUp.status === 'CANCELLED') {
      return { followUp, changed: false as const }
    }
    if (followUp.status === 'COMPLETED') {
      throw new HttpError(409, 'FOLLOW_UP_COMPLETED')
    }

    const updated = await tx.leadFollowUp.update({
      where: { id: followUp.id },
      data: { status: 'CANCELLED' },
    })
    await tx.leadActivity.create({
      data: {
        leadId: followUp.leadId,
        domainId: input.domainId,
        actorUserId: input.actorUserId,
        type: 'FOLLOW_UP_CANCELLED',
        note: followUp.title,
        metadata: { followUpId: followUp.id },
      },
    })
    return { followUp: updated, changed: true as const }
  })
}

export type ReminderResult = {
  claimed: number
  sent: string[]
  failed: string[]
  skipped: string[]
}

/**
 * Send at most one reminder per pending follow-up.
 *
 * Concurrency safety comes from an atomic compare-and-set claim
 * (`reminderClaimedAt` / `reminderClaimToken`) before the email is sent, never
 * from an in-memory lock. A successful send finalizes `reminderSentAt`; a mail
 * failure releases the claim so a later run can retry, and never touches the
 * follow-up's business status. The only duplicate window is a process crash
 * after the provider accepts the message but before `reminderSentAt` commits.
 */
/**
 * @deprecated P1.4 routes new reminders through `CommunicationDelivery` and the
 * authenticated `/api/cron/communications` worker. This legacy implementation
 * remains exported for backwards compatibility and its existing tests; it is no
 * longer called by the housekeeping cron. Keep it for a single release only.
 */
export async function processFollowUpReminders(input: {
  now?: Date
  windowHours?: number
  claimTtlMinutes?: number
  send?: (mail: MailInput) => Promise<void>
} = {}): Promise<ReminderResult> {
  const now = input.now ?? new Date()
  const windowEnd = new Date(now.getTime() + (input.windowHours ?? 24) * 60 * 60 * 1000)
  const staleBefore = new Date(now.getTime() - (input.claimTtlMinutes ?? 10) * 60 * 1000)
  const send = input.send ?? defaultSendMail
  const result: ReminderResult = { claimed: 0, sent: [], failed: [], skipped: [] }

  // Bound the loop so a misconfigured dataset cannot run forever.
  for (let i = 0; i < 500; i++) {
    const candidate = await client.leadFollowUp.findFirst({
      where: {
        status: 'PENDING',
        reminderSentAt: null,
        dueAt: { lte: windowEnd },
        OR: [
          { reminderClaimedAt: null },
          { reminderClaimedAt: { lt: staleBefore } },
        ],
      },
      orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        title: true,
        dueAt: true,
        assignedTo: { select: { email: true, fullname: true } },
        lead: {
          select: {
            project: { select: { name: true } },
            customer: { select: { name: true } },
            domain: { select: { name: true, notificationEmails: true } },
          },
        },
      },
    })
    if (!candidate) break

    const token = randomUUID()
    const claimed = await client.leadFollowUp.updateMany({
      where: {
        id: candidate.id,
        status: 'PENDING',
        reminderSentAt: null,
        OR: [
          { reminderClaimedAt: null },
          { reminderClaimedAt: { lt: staleBefore } },
        ],
      },
      data: { reminderClaimedAt: now, reminderClaimToken: token },
    })
    // Another concurrent cron run won the claim; move on.
    if (claimed.count === 0) continue

    result.claimed += 1

    const agentEmail = candidate.assignedTo.email?.trim()
    const recipients = agentEmail
      ? [agentEmail]
      : candidate.lead.domain.notificationEmails.filter(Boolean)
    if (recipients.length === 0) {
      await client.leadFollowUp.updateMany({
        where: { id: candidate.id, reminderClaimToken: token },
        data: { reminderClaimedAt: null, reminderClaimToken: null },
      })
      result.skipped.push(candidate.id)
      continue
    }

    const customer = candidate.lead.customer.name ?? 'the customer'
    const project = candidate.lead.project?.name
    const when = candidate.dueAt.toISOString()
    try {
      await send({
        to: recipients,
        subject: `Follow-up reminder: ${candidate.title} (${candidate.lead.domain.name})`,
        text: [
          `Hi ${candidate.assignedTo.fullname || ''},`,
          '',
          `Follow-up due: ${candidate.title}`,
          `Customer: ${customer}`,
          ...(project ? [`Project: ${project}`] : []),
          `Due: ${when}`,
          '',
          'Open the RealChat dashboard to review the lead and record the outcome.',
        ].join('\n'),
      })
      await client.leadFollowUp.updateMany({
        where: { id: candidate.id, reminderClaimToken: token },
        data: {
          reminderSentAt: now,
          reminderClaimedAt: null,
          reminderClaimToken: null,
        },
      })
      result.sent.push(candidate.id)
    } catch (error) {
      // Delivery failed: release the claim for a later retry, keep PENDING.
      await client.leadFollowUp.updateMany({
        where: { id: candidate.id, reminderClaimToken: token },
        data: { reminderClaimedAt: null, reminderClaimToken: null },
      })
      result.failed.push(candidate.id)
      logger.warn('follow-up reminder failed', {
        followUpId: candidate.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return result
}
