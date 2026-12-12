import 'server-only'
import type { LeadConversionEventType, LeadStatus, Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import {
  firstTouchFromRoom,
  hasAcquisitionData,
  lastTouchFromRoom,
  serializeTouch,
  type NormalizedTouch,
} from '@/lib/attribution'

type Tx = Prisma.TransactionClient

export type ConversionEventInput = {
  domainId: string
  eventType: LeadConversionEventType
  dedupeKey: string
  occurredAt?: Date
  leadId?: string | null
  roomId?: string | null
  projectId?: string | null
}

/**
 * Append-only event write. `createMany(skipDuplicates)` compiles to
 * `INSERT ... ON CONFLICT DO NOTHING`, so a retried business operation or a
 * concurrent writer cannot create a second row for the same occurrence and,
 * unlike a caught P2002 inside a transaction, it does not poison the caller's
 * transaction.
 */
export async function recordConversionEvent(tx: Tx, input: ConversionEventInput): Promise<void> {
  await tx.leadConversionEvent.createMany({
    data: [
      {
        domainId: input.domainId,
        eventType: input.eventType,
        dedupeKey: input.dedupeKey,
        occurredAt: input.occurredAt ?? new Date(),
        leadId: input.leadId ?? null,
        roomId: input.roomId ?? null,
        projectId: input.projectId ?? null,
      },
    ],
    skipDuplicates: true,
  })
}

export async function recordConversationStarted(
  tx: Tx,
  input: { domainId: string; roomId: string; occurredAt: Date }
): Promise<void> {
  await recordConversionEvent(tx, {
    domainId: input.domainId,
    eventType: 'CONVERSATION_STARTED',
    dedupeKey: `room_started:${input.roomId}`,
    occurredAt: input.occurredAt,
    roomId: input.roomId,
  })
}

export async function recordLeadCaptured(
  tx: Tx,
  lead: { id: string; domainId: string; roomId: string; projectId: string | null; createdAt: Date }
): Promise<void> {
  await recordConversionEvent(tx, {
    domainId: lead.domainId,
    eventType: 'LEAD_CAPTURED',
    dedupeKey: `lead_captured:${lead.id}`,
    occurredAt: lead.createdAt,
    leadId: lead.id,
    roomId: lead.roomId,
    projectId: lead.projectId,
  })
}

const STAGE_EVENT: Partial<Record<LeadStatus, LeadConversionEventType>> = {
  QUALIFIED: 'LEAD_QUALIFIED',
  SITE_VISIT_SCHEDULED: 'SITE_VISIT_SCHEDULED',
  SITE_VISIT_COMPLETED: 'SITE_VISIT_COMPLETED',
  CONVERTED: 'LEAD_CONVERTED',
  LOST: 'LEAD_LOST',
}

/**
 * One event per actual stage-history row. The history id is the dedupe key, so
 * repeating the current status (which does not write history) never emits an
 * event, and a retried transition cannot emit a second one.
 */
export async function recordStageEvent(
  tx: Tx,
  input: {
    historyId: string
    leadId: string
    domainId: string
    roomId: string
    projectId: string | null
    toStatus: LeadStatus
    occurredAt: Date
  }
): Promise<void> {
  const eventType = STAGE_EVENT[input.toStatus]
  if (!eventType) return
  await recordConversionEvent(tx, {
    domainId: input.domainId,
    eventType,
    dedupeKey: `stage:${input.historyId}`,
    occurredAt: input.occurredAt,
    leadId: input.leadId,
    roomId: input.roomId,
    projectId: input.projectId,
  })
}

type AttributionRoom = {
  pageUrl: string | null
  utm: Prisma.JsonValue | null
  referrer: string | null
  gclid: string | null
  fbclid: string | null
  lastTouch: Prisma.JsonValue | null
  createdAt: Date
}

function firstAttributionFields(touch: NormalizedTouch) {
  return {
    firstSource: touch.source,
    firstMedium: touch.medium,
    firstCampaign: touch.campaign,
    firstContent: touch.content,
    firstTerm: touch.term,
    firstReferrer: touch.referrer,
    firstLandingPath: touch.landingPath,
    firstGclid: touch.gclid,
    firstFbclid: touch.fbclid,
  }
}

function lastAttributionFields(touch: NormalizedTouch) {
  return {
    lastSource: touch.source,
    lastMedium: touch.medium,
    lastCampaign: touch.campaign,
    lastContent: touch.content,
    lastTerm: touch.term,
    lastReferrer: touch.referrer,
    lastLandingPath: touch.landingPath,
    lastGclid: touch.gclid,
    lastFbclid: touch.fbclid,
  }
}

/**
 * Snapshot the room's first/last touch onto the lead. Idempotent: the first
 * touch is never overwritten once a row exists.
 */
export async function ensureLeadAttribution(
  tx: Tx,
  lead: { id: string; domainId: string; roomId: string }
): Promise<void> {
  const existing = await tx.leadAttribution.findUnique({
    where: { leadId: lead.id },
    select: { id: true },
  })
  if (existing) return

  const room = (await tx.chatRoom.findUnique({
    where: { id: lead.roomId },
    select: {
      pageUrl: true,
      utm: true,
      referrer: true,
      gclid: true,
      fbclid: true,
      lastTouch: true,
      createdAt: true,
    },
  })) as AttributionRoom | null
  if (!room) return

  const first = firstTouchFromRoom(room)
  const last = lastTouchFromRoom(room)

  await tx.leadAttribution.createMany({
    data: [
      {
        domainId: lead.domainId,
        leadId: lead.id,
        ...firstAttributionFields(first),
        firstTouchAt: room.createdAt,
        ...lastAttributionFields(last),
        lastTouchAt: last.at ? new Date(last.at) : room.createdAt,
      },
    ],
    skipDuplicates: true,
  })
}

/**
 * Record a later meaningful touch on a restored session. Direct revisits are
 * ignored so a known campaign is not erased. The same last-touch update is
 * applied to the lead when the session already produced one.
 */
export async function recordAttributionTouch(input: {
  domainId: string
  roomId: string
  touch: NormalizedTouch
}): Promise<{ updated: boolean }> {
  if (!hasAcquisitionData(input.touch)) return { updated: false }

  return client.$transaction(async (tx) => {
    const room = await tx.chatRoom.findFirst({
      where: { id: input.roomId, domainId: input.domainId },
      select: { id: true },
    })
    if (!room) return { updated: false }

    const at = input.touch.at ? new Date(input.touch.at) : new Date()
    await tx.chatRoom.update({
      where: { id: room.id },
      data: { lastTouch: serializeTouch({ ...input.touch, at: at.toISOString() }) as Prisma.InputJsonValue },
    })

    const lead = await tx.lead.findUnique({
      where: { roomId: room.id },
      select: { id: true, domainId: true },
    })
    if (lead) {
      await tx.leadAttribution.updateMany({
        where: { leadId: lead.id, domainId: lead.domainId },
        data: { ...lastAttributionFields(input.touch), lastTouchAt: at },
      })
    }

    return { updated: true }
  })
}
