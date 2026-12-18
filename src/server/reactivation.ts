import 'server-only'
import type { Prisma, ReactivationTargetStatus } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { csvRecords } from '@/lib/csv'
import { buildTemplateSend, templateNeeds } from '@/lib/whatsapp/templates'
import { companyName, resolveVariable, toWaId, isStopReply, defaultSource } from '@/lib/reactivation'
import { assertFeature, domainHasFeature, workspaceIdOf } from '@/server/billing'
import { publishMessageCreated } from '@/server/conversation-ownership'
import { sendAgentWhatsAppReply } from '@/server/communications/whatsapp/whatsapp.service'
import { isAgentActive } from '@/server/agent/run'
import { localParts, nextDaytime, zonedTime } from '@/server/follow-ups/time'

const DAY = 86_400_000
/** Leads that talked to us, or were re-contacted, this recently are left alone. */
export const QUIET_WINDOW_MS = 30 * DAY
/** At most this many sends per campaign per cron pass, to spread them out. */
const PER_RUN = 10
export const MAX_IMPORT_ROWS = 2000
export const MAX_IMPORT_BYTES = 2_000_000
/** Leads whose reply is still being handled by the AI with the re-contact context. */
export const REPLY_CONTEXT_MS = 14 * DAY

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

export async function createCampaign(input: { domainId: string; userId: string; name: string }) {
  await assertFeature(await workspaceIdOf(input.domainId), 'followUps')
  return client.reactivationCampaign.create({
    data: { domainId: input.domainId, createdByUserId: input.userId, name: input.name },
    select: { id: true },
  })
}

async function campaignOf(domainId: string, campaignId: string) {
  const c = await client.reactivationCampaign.findFirst({ where: { id: campaignId, domainId } })
  if (!c) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND')
  return c
}

/** Template, variable sources and daily limit. Changing them while running applies to the next sends. */
export async function updateCampaignSettings(input: {
  domainId: string
  campaignId: string
  name?: string
  templateId: string | null
  variables: Record<string, string>
  dailyLimit: number
}) {
  const campaign = await campaignOf(input.domainId, input.campaignId)
  if (campaign.status === 'COMPLETED') throw new HttpError(409, 'CAMPAIGN_COMPLETED')
  if (input.templateId) {
    const t = await client.whatsAppTemplate.findFirst({ where: { id: input.templateId, domainId: input.domainId }, select: { id: true } })
    if (!t) throw new HttpError(404, 'TEMPLATE_NOT_FOUND')
  }
  await client.reactivationCampaign.update({
    where: { id: campaign.id },
    data: {
      ...(input.name ? { name: input.name } : {}),
      templateId: input.templateId,
      variables: input.variables,
      dailyLimit: input.dailyLimit,
    },
  })
}

/** What must hold before a campaign may send; the reasons are shown on the page. */
export async function readinessOf(domainId: string, campaignId: string): Promise<string[]> {
  const campaign = await client.reactivationCampaign.findFirst({
    where: { id: campaignId, domainId },
    select: {
      variables: true,
      template: { select: { status: true, components: true, name: true } },
      _count: { select: { targets: { where: { status: 'QUEUED' } } } },
    },
  })
  if (!campaign) return ['Campaign not found.']
  const problems: string[] = []
  const [number, feature] = await Promise.all([
    client.whatsAppConfig.findFirst({ where: { domainId, isActive: true }, select: { id: true } }),
    domainHasFeature(domainId, 'followUps'),
  ])
  if (!feature) problems.push('Your plan does not include automatic follow-ups. Upgrade under Billing.')
  if (!number) problems.push('Connect a WhatsApp number under Website settings → WhatsApp.')
  if (!campaign.template) problems.push('Pick an approved WhatsApp template.')
  else {
    if (campaign.template.status !== 'APPROVED') problems.push(`The template "${campaign.template.name}" is not approved by Meta yet.`)
    const needs = templateNeeds(campaign.template)
    if (needs.header.kind !== 'none' || needs.buttons.length) {
      problems.push('Pick a template with only text variables in its body (no header media or button values).')
    }
  }
  if (campaign._count.targets === 0) problems.push('Add leads first: import a file or add quiet leads.')
  return problems
}

export async function startCampaign(domainId: string, campaignId: string) {
  const campaign = await campaignOf(domainId, campaignId)
  if (campaign.status === 'COMPLETED') throw new HttpError(409, 'CAMPAIGN_COMPLETED')
  const problems = await readinessOf(domainId, campaignId)
  if (problems.length) throw new HttpError(409, 'CAMPAIGN_NOT_READY', { problems })
  await client.reactivationCampaign.update({
    where: { id: campaign.id },
    data: { status: 'RUNNING', startedAt: campaign.startedAt ?? new Date() },
  })
}

export async function pauseCampaign(domainId: string, campaignId: string) {
  const campaign = await campaignOf(domainId, campaignId)
  if (campaign.status !== 'RUNNING') return
  await client.reactivationCampaign.update({ where: { id: campaign.id }, data: { status: 'PAUSED' } })
}

export async function setTargetOutcome(input: { domainId: string; targetId: string; outcome: 'INTERESTED' | 'NOT_INTERESTED' }) {
  const { count } = await client.reactivationTarget.updateMany({
    where: { id: input.targetId, domainId: input.domainId, status: { in: ['SENT', 'REPLIED', 'INTERESTED', 'NOT_INTERESTED'] } },
    data: { status: input.outcome, outcomeAt: new Date() },
  })
  if (!count) throw new HttpError(409, 'TARGET_NOT_SENT')
}

// ---------------------------------------------------------------------------
// Adding leads
// ---------------------------------------------------------------------------

export type ImportReport = {
  total: number
  created: number
  existing: number
  duplicates: number
  errors: { row: number; message: string }[]
}

function parseDate(v: string | null): Date | null {
  if (!v) return null
  // Accept 2024-03-15 and 15/03/2024 (day first, as written in Pakistan).
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v.trim())
  const d = dmy ? new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]))) : new Date(v)
  return Number.isNaN(d.getTime()) || d.getTime() > Date.now() ? null : d
}

const pick = (r: Record<string, string>, ...keys: string[]) => {
  for (const k of keys) if (r[k]?.trim()) return r[k].trim()
  return null
}

/**
 * Imports old leads from a CSV (name, phone required; email, project, notes,
 * last_contacted optional) straight into a campaign. Each new person gets a
 * customer, a closed WhatsApp conversation keyed on their number (so a reply
 * lands in it) and a lead. No lead alerts, webhooks or follow-ups fire: these
 * are not new enquiries. People already in RealChat are matched by number.
 */
export async function importOldLeads(input: { domainId: string; campaignId: string; userId: string; csv: string }): Promise<ImportReport> {
  const campaign = await campaignOf(input.domainId, input.campaignId)
  if (campaign.status === 'COMPLETED') throw new HttpError(409, 'CAMPAIGN_COMPLETED')
  if (new TextEncoder().encode(input.csv).length > MAX_IMPORT_BYTES) throw new HttpError(413, 'FILE_TOO_LARGE')
  const { headers, records } = csvRecords(input.csv)
  if (!headers.some((h) => ['phone', 'mobile', 'whatsapp', 'number', 'phone_number'].includes(h))) {
    throw new HttpError(400, 'MISSING_PHONE_COLUMN')
  }
  if (records.length > MAX_IMPORT_ROWS) throw new HttpError(400, 'TOO_MANY_ROWS')

  const report: ImportReport = { total: records.length, created: 0, existing: 0, duplicates: 0, errors: [] }
  const domain = await client.domain.findUniqueOrThrow({ where: { id: input.domainId }, select: { workspaceId: true } })
  const projects = await client.realEstateProject.findMany({ where: { domainId: input.domainId }, select: { id: true, name: true } })
  const projectByName = new Map(projects.map((p) => [p.name.trim().toLowerCase(), p.id]))

  // People already here, by WhatsApp id: from linked identities, then stored phones.
  const known = new Map<string, string>()
  const identities = await client.contactIdentity.findMany({
    where: { domainId: input.domainId, kind: 'WA_ID' },
    select: { externalId: true, customerId: true },
  })
  for (const i of identities) known.set(i.externalId, i.customerId)
  const phones = await client.customer.findMany({
    where: { domainId: input.domainId, phone: { not: null } },
    select: { id: true, phone: true },
    take: 50_000,
  })
  for (const c of phones) {
    const id = toWaId(c.phone)
    if (id && !known.has(id)) known.set(id, c.id)
  }

  const seen = new Set<string>()
  for (const [index, r] of records.entries()) {
    const row = index + 2 // header is row 1
    const waId = toWaId(pick(r, 'phone', 'mobile', 'whatsapp', 'number', 'phone_number'))
    if (!waId) {
      report.errors.push({ row, message: 'No valid phone number.' })
      continue
    }
    if (seen.has(waId)) {
      report.duplicates += 1
      continue
    }
    seen.add(waId)
    const name = pick(r, 'name', 'full_name', 'customer', 'client')?.slice(0, 100) ?? null
    const email = pick(r, 'email', 'e-mail')?.slice(0, 200) ?? null
    const notes = pick(r, 'notes', 'note', 'remarks', 'comments')?.slice(0, 1000) ?? null
    const projectName = pick(r, 'project', 'interest', 'property')
    const projectId = projectName ? (projectByName.get(projectName.toLowerCase()) ?? null) : null
    const lastContacted = parseDate(pick(r, 'last_contacted', 'last_contact', 'date', 'enquiry_date'))

    try {
      const existingCustomer = known.get(waId)
      const saved = await client.$transaction(async (tx) => {
        if (existingCustomer) {
          const lead = await tx.lead.findFirst({
            where: { domainId: input.domainId, customerId: existingCustomer },
            orderBy: { createdAt: 'desc' },
            select: { id: true },
          })
          if (lead) return { id: lead.id, created: false }
        }
        const customerId =
          existingCustomer ??
          (await tx.customer.create({ data: { domainId: input.domainId, name, email, phone: `+${waId}` }, select: { id: true } })).id
        await tx.contactIdentity.createMany({
          data: [{ workspaceId: domain.workspaceId, domainId: input.domainId, customerId, channelType: 'WHATSAPP', kind: 'WA_ID', externalId: waId }],
          skipDuplicates: true,
        })
        const room = await tx.chatRoom.create({
          data: {
            domainId: input.domainId,
            customerId,
            channel: 'WHATSAPP',
            externalThreadId: waId,
            status: 'CLOSED',
            projectId,
            lastActivityAt: lastContacted ?? new Date(),
          },
          select: { id: true },
        })
        const lead = await tx.lead.create({
          data: { domainId: input.domainId, customerId, roomId: room.id, projectId, status: 'CONTACTED' },
          select: { id: true },
        })
        await tx.leadActivity.create({
          data: {
            domainId: input.domainId,
            leadId: lead.id,
            actorUserId: input.userId,
            type: 'LEAD_CREATED',
            note: notes ? `Imported old lead. Notes: ${notes}` : 'Imported old lead',
            metadata: { imported: true, campaignId: campaign.id, lastContacted: lastContacted?.toISOString() ?? null },
          },
        })
        return { id: lead.id, created: true }
      })
      await client.reactivationTarget.createMany({
        data: [{ domainId: input.domainId, campaignId: campaign.id, leadId: saved.id }],
        skipDuplicates: true,
      })
      if (saved.created) report.created += 1
      else report.existing += 1
    } catch (error) {
      logger.warn('reactivation import row failed', { row, error: error instanceof Error ? error.message : String(error) })
      report.errors.push({ row, message: 'Could not save this row.' })
    }
  }
  return report
}

/** Adds leads already in RealChat that have been quiet for `quietDays` or more. */
export async function addQuietLeads(input: { domainId: string; campaignId: string; quietDays: number; now?: Date }): Promise<{ added: number }> {
  const campaign = await campaignOf(input.domainId, input.campaignId)
  if (campaign.status === 'COMPLETED') throw new HttpError(409, 'CAMPAIGN_COMPLETED')
  const now = input.now ?? new Date()
  const before = new Date(now.getTime() - Math.max(30, input.quietDays) * DAY)
  const leads = await client.lead.findMany({
    where: {
      domainId: input.domainId,
      status: { in: ['NEW', 'CONTACTED', 'QUALIFIED', 'LOST'] },
      customer: { phone: { not: null }, optedOutAt: null },
      room: { lastActivityAt: { lt: before } },
      reactivationTargets: { none: { campaignId: campaign.id } },
    },
    select: { id: true },
    take: MAX_IMPORT_ROWS,
  })
  const { count } = await client.reactivationTarget.createMany({
    data: leads.map((l) => ({ domainId: input.domainId, campaignId: campaign.id, leadId: l.id })),
    skipDuplicates: true,
  })
  return { added: count }
}

// ---------------------------------------------------------------------------
// Sending (cron)
// ---------------------------------------------------------------------------

function startOfLocalDay(now: Date, timezone: string): Date {
  return zonedTime(localParts(now, timezone).date, 0, timezone)
}

export type ReactivationRunResult = { campaigns: number; sent: number; skipped: number; failed: number }

/**
 * Sends the next few messages of each running campaign: daytime only, within
 * the daily limit, one lead at a time. Each target is claimed with a
 * conditional update, so overlapping cron passes never send twice.
 */
export async function runReactivation(input: { now?: Date } = {}): Promise<ReactivationRunResult> {
  const now = input.now ?? new Date()
  const result: ReactivationRunResult = { campaigns: 0, sent: 0, skipped: 0, failed: 0 }
  const campaigns = await client.reactivationCampaign.findMany({
    where: { status: 'RUNNING' },
    select: {
      id: true,
      domainId: true,
      dailyLimit: true,
      variables: true,
      template: {
        select: { id: true, name: true, language: true, status: true, parameterFormat: true, components: true, businessAccountId: true },
      },
      domain: { select: { name: true, timezone: true, workspace: { select: { name: true } } } },
    },
    take: 100,
  })

  for (const c of campaigns) {
    result.campaigns += 1
    try {
      const tz = c.domain.timezone || 'UTC'
      if (nextDaytime(now, tz) > now) continue
      if (!(await domainHasFeature(c.domainId, 'followUps', now))) continue
      if (!c.template || c.template.status !== 'APPROVED') {
        await client.reactivationCampaign.update({ where: { id: c.id }, data: { status: 'PAUSED' } })
        logger.warn('reactivation paused: template not approved', { campaignId: c.id })
        continue
      }
      const sentToday = await client.reactivationTarget.count({
        where: { campaignId: c.id, sentAt: { gte: startOfLocalDay(now, tz) } },
      })
      let budget = Math.min(PER_RUN, c.dailyLimit - sentToday)
      while (budget > 0) {
        const next = await client.reactivationTarget.findFirst({
          where: { campaignId: c.id, status: 'QUEUED' },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        })
        if (!next) {
          await client.reactivationCampaign.update({ where: { id: c.id }, data: { status: 'COMPLETED', completedAt: now } })
          break
        }
        const outcome = await sendOne(c, next.id, now)
        if (outcome === 'claimed_elsewhere') continue
        result[outcome] += 1
        if (outcome === 'sent') budget -= 1
      }
    } catch (error) {
      logger.error('reactivation campaign pass failed', { campaignId: c.id, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return result
}

type RunningCampaign = {
  id: string
  domainId: string
  variables: Prisma.JsonValue
  template: { id: string; name: string; language: string; status: string; parameterFormat: string; components: Prisma.JsonValue; businessAccountId: string } | null
  domain: { name: string; workspace: { name: string } }
}

async function sendOne(c: RunningCampaign, targetId: string, now: Date): Promise<'sent' | 'skipped' | 'failed' | 'claimed_elsewhere'> {
  // Claim: only one pass moves QUEUED forward.
  const claimed = await client.reactivationTarget.updateMany({
    where: { id: targetId, status: 'QUEUED' },
    data: { status: 'SENT', sentAt: now },
  })
  if (claimed.count === 0) return 'claimed_elsewhere'

  const finish = async (status: ReactivationTargetStatus, reason: string | null, extra: Prisma.ReactivationTargetUpdateInput = {}) => {
    await client.reactivationTarget.update({
      where: { id: targetId },
      data: { status, reason, ...(status === 'SENT' ? {} : { sentAt: null }), ...extra },
    })
  }

  const target = await client.reactivationTarget.findUniqueOrThrow({
    where: { id: targetId },
    select: {
      lead: {
        select: {
          id: true,
          status: true,
          customerId: true,
          project: { select: { name: true } },
          customer: { select: { name: true, phone: true, optedOutAt: true } },
        },
      },
    },
  })
  const { lead } = target
  if (lead.customer.optedOutAt) return finish('SKIPPED', 'OPTED_OUT').then(() => 'skipped' as const)
  if (lead.status === 'CONVERTED') return finish('SKIPPED', 'CONVERTED').then(() => 'skipped' as const)
  const waId = toWaId(lead.customer.phone)
  if (!waId) return finish('SKIPPED', 'NO_PHONE').then(() => 'skipped' as const)

  const since = new Date(now.getTime() - QUIET_WINDOW_MS)
  const [recentChat, recentCampaign] = await Promise.all([
    client.chatMessage.findFirst({
      where: { senderType: 'VISITOR', createdAt: { gte: since }, chatRoom: { domainId: c.domainId, customerId: lead.customerId } },
      select: { id: true },
    }),
    client.reactivationTarget.findFirst({
      where: { id: { not: targetId }, domainId: c.domainId, lead: { customerId: lead.customerId }, sentAt: { gte: since } },
      select: { id: true },
    }),
  ])
  if (recentChat) return finish('SKIPPED', 'ACTIVE_CHAT').then(() => 'skipped' as const)
  if (recentCampaign) return finish('SKIPPED', 'RECENTLY_CONTACTED').then(() => 'skipped' as const)

  // The conversation the reply will land in: the one keyed on this number.
  let room = await client.chatRoom.findFirst({
    where: { domainId: c.domainId, channel: 'WHATSAPP', customerId: lead.customerId, externalThreadId: waId },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  })
  if (!room) {
    room = await client.chatRoom.create({
      data: { domainId: c.domainId, customerId: lead.customerId, channel: 'WHATSAPP', externalThreadId: waId, status: 'CLOSED' },
      select: { id: true },
    })
  }

  const sources = (c.variables && typeof c.variables === 'object' && !Array.isArray(c.variables) ? c.variables : {}) as Record<string, string>
  const ctx = { customerName: lead.customer.name, companyName: companyName(c.domain.workspace.name, c.domain.name), projectName: lead.project?.name ?? null }
  const needs = templateNeeds(c.template!)
  const body = Object.fromEntries(needs.body.map((v) => [v, resolveVariable(sources[v] ?? defaultSource(v), ctx)]))
  const built = buildTemplateSend(c.template!, { body })
  if (!built.ok) return finish('FAILED', `TEMPLATE:${built.error}`).then(() => 'failed' as const)

  const message = await client.$transaction(async (tx) => {
    const m = await tx.chatMessage.create({
      data: {
        chatRoomId: room.id,
        message: built.text,
        senderType: 'BOT',
        kind: 'template',
        deliveryStatus: 'QUEUED',
        idempotencyKey: `reactivation:${targetId}`,
        metadata: {
          channel: 'WHATSAPP',
          reactivation: { campaignId: c.id, targetId },
          content: { kind: 'template', text: built.text, template: { id: c.template!.id, name: c.template!.name, language: c.template!.language } },
        },
      },
      select: { id: true },
    })
    await tx.chatRoom.update({ where: { id: room.id }, data: { lastActivityAt: now } })
    await tx.reactivationTarget.update({ where: { id: targetId }, data: { messageId: m.id } })
    await tx.leadActivity.create({
      data: {
        domainId: c.domainId,
        leadId: lead.id,
        type: 'NOTE_ADDED',
        note: 'Re-contacted on WhatsApp to ask if they are still looking',
        metadata: { reactivation: { campaignId: c.id, targetId } },
      },
    })
    return m
  })
  await publishMessageCreated(room.id, message.id, c.domainId)

  try {
    const sent = await sendAgentWhatsAppReply({
      domainId: c.domainId,
      roomId: room.id,
      messageId: message.id,
      content: built.text,
      outbound: { template: { name: c.template!.name, languageCode: c.template!.language, components: built.components } },
      templateBusinessAccountId: c.template!.businessAccountId,
    })
    if (!sent.accepted) return finish('FAILED', `SEND_FAILED:${sent.error ?? 'unknown'}`.slice(0, 200)).then(() => 'failed' as const)
  } catch (error) {
    const code = error instanceof HttpError ? error.code : error instanceof Error ? error.message : String(error)
    await client.chatMessage.updateMany({ where: { id: message.id }, data: { deliveryStatus: 'FAILED', deliveryError: code.slice(0, 200) } })
    return finish('FAILED', `SEND_FAILED:${code}`.slice(0, 200)).then(() => 'failed' as const)
  }
  await client.reactivationCampaign.update({ where: { id: c.id }, data: { lastSentAt: now } })
  return 'sent'
}

// ---------------------------------------------------------------------------
// Replies (WhatsApp inbound)
// ---------------------------------------------------------------------------

export const STOP_CONFIRMATION = 'Okay, we will not message you again. Thank you, and sorry for the trouble.'

/**
 * Called for each inbound WhatsApp message. When the sender is a lead we
 * re-contacted, records the reply: "stop" opts them out for good; anything
 * else marks them as replied and reopens the closed conversation for the AI
 * agent (or the team). Returns what the caller should do next.
 */
export async function handleReactivationReply(input: {
  domainId: string
  roomId: string
  text: string | null
  now?: Date
}): Promise<{ matched: false } | { matched: true; optedOut: boolean; status: string }> {
  const now = input.now ?? new Date()
  const room = await client.chatRoom.findFirst({
    where: { id: input.roomId, domainId: input.domainId },
    select: { id: true, status: true, customerId: true },
  })
  if (!room) return { matched: false }
  const targets = await client.reactivationTarget.findMany({
    where: { domainId: input.domainId, status: { in: ['SENT', 'REPLIED'] }, lead: { customerId: room.customerId } },
    select: { id: true, status: true, leadId: true },
  })
  if (targets.length === 0) return { matched: false }
  const ids = targets.map((t) => t.id)

  if (isStopReply(input.text)) {
    await client.$transaction([
      client.reactivationTarget.updateMany({ where: { id: { in: ids } }, data: { status: 'OPTED_OUT', outcomeAt: now, repliedAt: now } }),
      client.customer.update({ where: { id: room.customerId }, data: { optedOutAt: now } }),
      client.leadNurture.updateMany({ where: { leadId: { in: targets.map((t) => t.leadId) }, status: 'ACTIVE' }, data: { status: 'STOPPED', stopReason: 'opted_out', nextAt: null } }),
      client.chatRoom.update({ where: { id: room.id }, data: { status: 'CLOSED' } }),
    ])
    return { matched: true, optedOut: true, status: 'CLOSED' }
  }

  await client.reactivationTarget.updateMany({
    where: { id: { in: ids }, status: 'SENT' },
    data: { status: 'REPLIED', repliedAt: now },
  })
  let status = room.status
  if (room.status === 'CLOSED') {
    const agentFirst = await isAgentActive(input.domainId)
    status = agentFirst ? 'BOT' : 'WAITING_AGENT'
    await client.chatRoom.updateMany({
      where: { id: room.id, status: 'CLOSED' },
      data: { status, handoffRequestedAt: agentFirst ? null : now },
    })
  }
  return { matched: true, optedOut: false, status }
}

/** Tells the person we stopped, inside the 24-hour window their message opened. */
export async function confirmOptOut(domainId: string, roomId: string): Promise<void> {
  const message = await client.chatMessage.create({
    data: {
      chatRoomId: roomId,
      message: STOP_CONFIRMATION,
      senderType: 'BOT',
      kind: 'text',
      deliveryStatus: 'QUEUED',
      metadata: { channel: 'WHATSAPP', optOut: true, content: { kind: 'text', text: STOP_CONFIRMATION } },
    },
    select: { id: true },
  })
  await publishMessageCreated(roomId, message.id, domainId)
  await sendAgentWhatsAppReply({ domainId, roomId, messageId: message.id, content: STOP_CONFIRMATION })
}

/** A line for the AI agent's context when it answers a lead we re-contacted. */
export async function reactivationContext(domainId: string, roomId: string, now: Date = new Date()): Promise<string | null> {
  const room = await client.chatRoom.findFirst({ where: { id: roomId, domainId }, select: { customerId: true } })
  if (!room) return null
  const target = await client.reactivationTarget.findFirst({
    where: {
      domainId,
      status: { in: ['SENT', 'REPLIED', 'INTERESTED'] },
      sentAt: { gte: new Date(now.getTime() - REPLY_CONTEXT_MS) },
      lead: { customerId: room.customerId },
    },
    orderBy: { sentAt: 'desc' },
    select: { lead: { select: { createdAt: true, project: { select: { name: true } } } } },
  })
  if (!target) return null
  const since = target.lead.createdAt.toISOString().slice(0, 10)
  return [
    'This person is an earlier lead (in our records since ' + since + (target.lead.project ? `, interested in ${target.lead.project.name}` : '') + ').',
    'We messaged them on WhatsApp after a long gap to ask whether they are still looking for a property.',
    'Be brief and warm. Find out if they are still looking; if yes, ask what they need now (area, budget, timeline) and offer options or a visit.',
    'If they are not interested, thank them and do not push. If they ask not to be contacted, confirm politely and stop.',
  ].join(' ')
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export async function listCampaigns(domainId: string) {
  const campaigns = await client.reactivationCampaign.findMany({
    where: { domainId },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: { id: true, name: true, status: true, createdAt: true, startedAt: true, completedAt: true, dailyLimit: true },
  })
  const counts = await client.reactivationTarget.groupBy({
    by: ['campaignId', 'status'],
    where: { campaignId: { in: campaigns.map((c) => c.id) } },
    _count: { _all: true },
  })
  return campaigns.map((c) => ({
    ...c,
    counts: Object.fromEntries(counts.filter((k) => k.campaignId === c.id).map((k) => [k.status, k._count._all])) as Partial<Record<ReactivationTargetStatus, number>>,
  }))
}

export async function getCampaignDetail(domainId: string, campaignId: string, filter?: ReactivationTargetStatus) {
  const campaign = await client.reactivationCampaign.findFirst({
    where: { id: campaignId, domainId },
    select: {
      id: true,
      name: true,
      status: true,
      dailyLimit: true,
      variables: true,
      templateId: true,
      startedAt: true,
      completedAt: true,
      lastSentAt: true,
      createdAt: true,
      domain: { select: { name: true, workspace: { select: { name: true } } } },
    },
  })
  if (!campaign) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND')
  const [counts, targets, templates, problems] = await Promise.all([
    client.reactivationTarget.groupBy({ by: ['status'], where: { campaignId }, _count: { _all: true } }),
    client.reactivationTarget.findMany({
      where: { campaignId, ...(filter ? { status: filter } : {}) },
      orderBy: [{ repliedAt: { sort: 'desc', nulls: 'last' } }, { sentAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }],
      take: 200,
      select: {
        id: true,
        status: true,
        reason: true,
        sentAt: true,
        repliedAt: true,
        lead: {
          select: {
            id: true,
            status: true,
            customerId: true,
            customer: { select: { name: true, phone: true } },
            project: { select: { name: true } },
          },
        },
      },
    }),
    client.whatsAppTemplate.findMany({
      where: { domainId, status: 'APPROVED', category: { in: ['MARKETING', 'UTILITY'] } },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, language: true, category: true, components: true },
    }),
    readinessOf(domainId, campaignId),
  ])
  // Visits booked by re-contacted leads after the message went out.
  const sentLeads = await client.reactivationTarget.findMany({
    where: { campaignId, sentAt: { not: null } },
    select: { sentAt: true, lead: { select: { customerId: true } } },
  })
  const booked = sentLeads.length
    ? await client.booking.findMany({
        where: { domainId, customerId: { in: sentLeads.map((s) => s.lead.customerId) }, createdAt: { gte: campaign.startedAt ?? campaign.createdAt } },
        select: { customerId: true },
        distinct: ['customerId'],
      })
    : []
  const { domain, ...rest } = campaign
  return {
    campaign: rest,
    companyName: companyName(domain.workspace.name, domain.name),
    counts: Object.fromEntries(counts.map((k) => [k.status, k._count._all])) as Partial<Record<ReactivationTargetStatus, number>>,
    visitsBooked: booked.length,
    targets,
    templates: templates.map((t) => ({ id: t.id, name: t.name, language: t.language, category: t.category, needs: templateNeeds(t), body: (Array.isArray(t.components) ? (t.components as Array<{ type?: string; text?: string }>).find((x) => x.type?.toUpperCase() === 'BODY')?.text : null) ?? '' })),
    problems,
  }
}
