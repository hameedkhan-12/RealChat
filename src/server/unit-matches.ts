import 'server-only'
import type { CommunicationChannel, LeadStatus, Prisma, UnitMatchReason } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { WHATSAPP_TEMPLATES, normalizeWhatsAppId } from '@/lib/communications'
import { matchScore, priceLabel } from '@/lib/unit-match'
import { unitTitle } from '@/lib/units'
import { availableWhere } from '@/server/units'
import { enqueueDelivery } from '@/server/communications/delivery-store'
import { assertFeature, workspaceIdOf } from '@/server/billing'

/**
 * Match alerts: when a unit is added, comes back on sale or gets cheaper (a
 * database trigger sets PropertyUnit.matchReason), the communications cron
 * looks for waiting buyers it fits and lists them for the team, who send it
 * to the buyer on WhatsApp or email with one click.
 */

/** Buyers still in play, and lost ones from the last six months (often lost on price or availability). */
const WAITING: LeadStatus[] = ['NEW', 'CONTACTED', 'QUALIFIED', 'SITE_VISIT_SCHEDULED', 'SITE_VISIT_COMPLETED', 'NEGOTIATION']
const LOST_WINDOW_MS = 180 * 24 * 60 * 60 * 1000
const UNITS_PER_RUN = 50
const MATCHES_PER_UNIT = 50
const CANDIDATES = 3000

export type MatchRunResult = { units: number; matches: number }

/** Called by the communications cron. */
export async function runUnitMatching(now = new Date()): Promise<MatchRunResult> {
  const units = await client.propertyUnit.findMany({
    where: { matchReason: { not: null }, ...availableWhere(now), project: { status: 'ACTIVE' } },
    select: { id: true, domainId: true, projectId: true, kind: true, bedrooms: true, price: true, matchReason: true, heldForLeadId: true, soldToLeadId: true },
    orderBy: { updatedAt: 'asc' },
    take: UNITS_PER_RUN,
  })
  let matches = 0
  for (const unit of units) {
    matches += await matchUnit(unit, now)
  }
  return { units: units.length, matches }
}

async function matchUnit(
  unit: { id: string; domainId: string; projectId: string; kind: string; bedrooms: number | null; price: bigint; matchReason: UnitMatchReason | null },
  now: Date
): Promise<number> {
  const reason = unit.matchReason!
  const leads = await client.lead.findMany({
    where: {
      domainId: unit.domainId,
      mergedIntoLeadId: null,
      OR: [{ projectId: unit.projectId }, { projectId: null }],
      AND: [
        {
          OR: [
            { status: { in: WAITING } },
            { status: 'LOST', updatedAt: { gte: new Date(now.getTime() - LOST_WINDOW_MS) } },
          ],
        },
      ],
      customer: { optedOutAt: null },
      // Buyers who already bought here don't need the next unit.
      boughtUnits: { none: {} },
    },
    select: {
      id: true,
      projectId: true,
      room: { select: { projectId: true, qualification: { select: { budget: true, propertyType: true } } } },
    },
    orderBy: { updatedAt: 'desc' },
    take: CANDIDATES,
  })
  const price = Number(unit.price)
  const scored = leads
    .map((l) => ({
      leadId: l.id,
      score: matchScore(
        { projectId: unit.projectId, kind: unit.kind, bedrooms: unit.bedrooms, price },
        {
          projectId: l.projectId ?? l.room.projectId,
          budget: l.room.qualification?.budget ?? null,
          propertyType: l.room.qualification?.propertyType ?? null,
        }
      ),
    }))
    .filter((m): m is { leadId: string; score: number } => m.score != null)
    .sort((a, b) => b.score - a.score)
    .slice(0, MATCHES_PER_UNIT)

  return client.$transaction(async (tx) => {
    let created = 0
    if (scored.length) {
      created = (
        await tx.unitMatch.createMany({
          data: scored.map((m) => ({ domainId: unit.domainId, unitId: unit.id, leadId: m.leadId, reason, price: unit.price, score: m.score })),
          skipDuplicates: true,
        })
      ).count
      // Already listed and not yet sent: refresh with the new price and reason.
      await tx.unitMatch.updateMany({
        where: { unitId: unit.id, status: 'OPEN', leadId: { in: scored.map((m) => m.leadId) } },
        data: { reason, price: unit.price },
      })
    }
    await tx.propertyUnit.updateMany({ where: { id: unit.id, matchReason: reason }, data: { matchReason: null } })
    return created
  })
}

const MATCH_SELECT = {
  id: true,
  reason: true,
  status: true,
  price: true,
  score: true,
  sentAt: true,
  sentVia: true,
  createdAt: true,
  unit: {
    select: {
      id: true,
      code: true,
      kind: true,
      bedrooms: true,
      block: true,
      floor: true,
      size: true,
      price: true,
      status: true,
      heldUntil: true,
      project: { select: { id: true, name: true, currency: true } },
    },
  },
  lead: {
    select: {
      id: true,
      status: true,
      customerId: true,
      assignedTo: { select: { id: true, fullname: true } },
      customer: { select: { name: true, phone: true, email: true } },
      room: { select: { qualification: { select: { budget: true, propertyType: true } } } },
    },
  },
} satisfies Prisma.UnitMatchSelect

type MatchRow = Prisma.UnitMatchGetPayload<{ select: typeof MATCH_SELECT }>

export type UnitMatchGroup = {
  unit: { id: string; title: string; project: string; price: string; reason: UnitMatchReason; size: string | null }
  buyers: Array<{
    matchId: string
    leadId: string
    customerId: string
    name: string
    contact: string | null
    budget: string | null
    wants: string | null
    stage: LeadStatus
    agent: string | null
    status: 'OPEN' | 'SENT' | 'DISMISSED'
    sentAt: Date | null
    sentVia: CommunicationChannel | null
  }>
}


/**
 * Matches for units that are still free, newest first, grouped by unit.
 * Agents see their own buyers and buyers nobody has yet.
 */
export async function listUnitMatches(input: {
  domainId: string
  userId: string
  role: 'OWNER' | 'AGENT'
  show: 'open' | 'sent'
  now?: Date
}): Promise<UnitMatchGroup[]> {
  const now = input.now ?? new Date()
  const rows = await client.unitMatch.findMany({
    where: {
      domainId: input.domainId,
      status: input.show === 'open' ? 'OPEN' : 'SENT',
      unit: availableWhere(now),
      lead: { mergedIntoLeadId: null, ...(input.role === 'OWNER' ? {} : { OR: [{ assignedToUserId: input.userId }, { assignedToUserId: null }] }) },
    },
    select: MATCH_SELECT,
    orderBy: [{ createdAt: 'desc' }, { score: 'desc' }],
    take: 500,
  })
  const groups = new Map<string, UnitMatchGroup>()
  for (const r of rows) {
    let g = groups.get(r.unit.id)
    if (!g) {
      g = {
        unit: {
          id: r.unit.id,
          title: unitTitle(r.unit),
          project: r.unit.project.name,
          price: priceLabel(Number(r.unit.price), r.unit.project.currency),
          reason: r.reason,
          size: r.unit.size,
        },
        buyers: [],
      }
      groups.set(r.unit.id, g)
    }
    g.buyers.push(toBuyer(r))
  }
  for (const g of groups.values()) g.buyers.sort((a, b) => Number(b.status === 'OPEN') - Number(a.status === 'OPEN'))
  return [...groups.values()]
}

function toBuyer(r: MatchRow): UnitMatchGroup['buyers'][number] {
  const c = r.lead.customer
  return {
    matchId: r.id,
    leadId: r.lead.id,
    customerId: r.lead.customerId,
    name: c.name || c.phone || c.email || 'Unnamed buyer',
    contact: c.phone || c.email,
    budget: r.lead.room.qualification?.budget ?? null,
    wants: r.lead.room.qualification?.propertyType ?? null,
    stage: r.lead.status,
    agent: r.lead.assignedTo?.fullname ?? null,
    status: r.status,
    sentAt: r.sentAt,
    sentVia: r.sentVia,
  }
}

/**
 * Send one match to the buyer: WhatsApp when a number is connected, the
 * buyer has a phone and the `unit_available` template is approved; email
 * otherwise. Once only per match.
 */
export async function sendUnitMatch(input: { domainId: string; matchId: string; actorUserId: string; role: 'OWNER' | 'AGENT'; now?: Date }) {
  const now = input.now ?? new Date()
  await assertFeature(await workspaceIdOf(input.domainId), 'followUps')
  const match = await client.unitMatch.findFirst({
    where: { id: input.matchId, domainId: input.domainId },
    select: {
      id: true,
      status: true,
      unitId: true,
      unit: { select: { ...availableSelect, code: true, kind: true, bedrooms: true, block: true, floor: true } },
      lead: {
        select: {
          id: true,
          roomId: true,
          assignedToUserId: true,
          mergedIntoLeadId: true,
          customer: { select: { phone: true, email: true, optedOutAt: true } },
        },
      },
    },
  })
  if (!match) throw new HttpError(404, 'MATCH_NOT_FOUND')
  if (input.role !== 'OWNER' && match.lead.assignedToUserId && match.lead.assignedToUserId !== input.actorUserId) {
    throw new HttpError(403, 'MATCH_NOT_YOURS')
  }
  if (match.status !== 'OPEN') throw new HttpError(409, 'MATCH_ALREADY_HANDLED')
  if (match.lead.mergedIntoLeadId) throw new HttpError(409, 'MATCH_LEAD_MERGED')
  if (match.lead.customer.optedOutAt) throw new HttpError(409, 'MATCH_OPTED_OUT')
  const free = match.unit.status === 'AVAILABLE' || (match.unit.status === 'ON_HOLD' && match.unit.heldUntil && match.unit.heldUntil <= now)
  if (!free) throw new HttpError(409, 'UNIT_NOT_AVAILABLE')

  const [configs, template] = await Promise.all([
    client.whatsAppConfig.count({ where: { domainId: input.domainId, isActive: true } }),
    client.whatsAppTemplate.count({ where: { domainId: input.domainId, name: WHATSAPP_TEMPLATES.UNIT_MATCH.name, status: 'APPROVED' } }),
  ])
  const phone = normalizeWhatsAppId(match.lead.customer.phone)
  const email = match.lead.customer.email?.trim() || null
  const channel: CommunicationChannel | null = phone && configs > 0 && template > 0 ? 'WHATSAPP' : email ? 'EMAIL' : null
  if (!channel) throw new HttpError(409, 'MATCH_NO_CONTACT')

  return client.$transaction(async (tx) => {
    // Claim first, so two clicks (or two people) send once.
    const { count } = await tx.unitMatch.updateMany({
      where: { id: match.id, status: 'OPEN' },
      data: { status: 'SENT', sentAt: now, sentVia: channel, sentById: input.actorUserId },
    })
    if (!count) throw new HttpError(409, 'MATCH_ALREADY_HANDLED')
    await enqueueDelivery(tx, {
      domainId: input.domainId,
      channel,
      eventType: 'UNIT_MATCH',
      recipient: channel === 'WHATSAPP' ? phone! : email!,
      templateKey: 'unit-match',
      idempotencyKey: `unit-match:${match.id}`,
      leadId: match.lead.id,
      roomId: match.lead.roomId,
      metadata: { unitMatchId: match.id },
    })
    await tx.leadActivity.create({
      data: {
        leadId: match.lead.id,
        domainId: input.domainId,
        actorUserId: input.actorUserId,
        type: 'UNIT_MATCH_SENT',
        metadata: { unitId: match.unitId, unit: unitTitle(match.unit), channel },
      },
    })
    return { channel }
  })
}

const availableSelect = { status: true, heldUntil: true } as const

/** Not a fit after all (the team knows the buyer): drop it from the list. */
export async function dismissUnitMatch(input: { domainId: string; matchId: string; actorUserId: string; role: 'OWNER' | 'AGENT' }) {
  const match = await client.unitMatch.findFirst({
    where: { id: input.matchId, domainId: input.domainId },
    select: { id: true, lead: { select: { assignedToUserId: true } } },
  })
  if (!match) throw new HttpError(404, 'MATCH_NOT_FOUND')
  if (input.role !== 'OWNER' && match.lead.assignedToUserId && match.lead.assignedToUserId !== input.actorUserId) {
    throw new HttpError(403, 'MATCH_NOT_YOURS')
  }
  const { count } = await client.unitMatch.updateMany({ where: { id: match.id, status: 'OPEN' }, data: { status: 'DISMISSED' } })
  if (!count) throw new HttpError(409, 'MATCH_ALREADY_HANDLED')
  return { dismissed: true }
}
