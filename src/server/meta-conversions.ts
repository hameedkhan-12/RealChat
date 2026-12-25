import 'server-only'
import { createHash } from 'crypto'
import { Prisma, type LeadConversionEventType } from '@prisma/client'
import { client } from '@/lib/prisma'
import { getEnv } from '@/env'
import { logger } from '@/lib/logger'
import { decryptSecret } from '@/lib/secret-box'

/**
 * Meta (Facebook) Conversions API: tells Meta which chat leads booked a site
 * visit, came to the site and bought, so ad delivery optimises for real buyers
 * instead of form fillers.
 *
 * Source of truth is LeadConversionEvent (written by the sales flow). The
 * sender copies new events into MetaConversionDelivery (unique per event, so
 * each is reported at most once) and posts them in batches. Meta rejects a
 * whole batch if any event is older than 7 days, so older events are skipped.
 */

/** Which of our events Meta hears about, and as what. */
export const META_EVENTS: Partial<Record<LeadConversionEventType, { name: string; actionSource: 'chat' | 'physical_store' }>> = {
  LEAD_CAPTURED: { name: 'Lead', actionSource: 'chat' },
  SITE_VISIT_SCHEDULED: { name: 'Schedule', actionSource: 'chat' },
  SITE_VISIT_COMPLETED: { name: 'SiteVisit', actionSource: 'physical_store' },
  LEAD_CONVERTED: { name: 'Purchase', actionSource: 'physical_store' },
}
const META_EVENT_TYPES = Object.keys(META_EVENTS) as LeadConversionEventType[]

/** Meta refuses events older than 7 days; keep a margin for slow cron runs. */
const MAX_AGE_MS = 6.5 * 24 * 60 * 60 * 1000
const MAX_ATTEMPTS = 5
const BATCH = 200
const STALE_PROCESSING_MS = 5 * 60 * 1000
/** After a failed batch, wait before trying that website again. */
const RETRY_AFTER_MS = 10 * 60 * 1000

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Digits with the country code, as Meta matches phones. Pakistani local
 * numbers (03xx...) become 923xx...; anything else keeps its digits.
 */
export function normalizePhoneForMeta(raw: string | null | undefined): string | null {
  if (!raw) return null
  let digits = raw.replace(/\D/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.length === 11 && digits.startsWith('03')) digits = `92${digits.slice(1)}`
  if (digits.length === 10 && digits.startsWith('3')) digits = `92${digits}`
  return digits.length >= 8 && digits.length <= 15 ? digits : null
}

export function normalizeEmailForMeta(raw: string | null | undefined): string | null {
  const email = raw?.trim().toLowerCase()
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
}

/** The click id in Meta's `fbc` format: fb.1.<first seen, ms>.<fbclid>. */
export function fbcFrom(fbclid: string | null | undefined, seenAt: Date): string | null {
  const id = fbclid?.trim()
  return id ? `fb.1.${seenAt.getTime()}.${id}` : null
}

export type MetaUserData = { em?: string[]; ph?: string[]; external_id?: string[]; fbc?: string; country?: string[] }

/** Hashed matching keys. Raw contact details never leave the server. */
export function userDataFor(input: {
  customerId: string
  email: string | null
  phone: string | null
  fbclid: string | null
  roomCreatedAt: Date
}): MetaUserData | null {
  const email = normalizeEmailForMeta(input.email)
  const phone = normalizePhoneForMeta(input.phone)
  const fbc = fbcFrom(input.fbclid, input.roomCreatedAt)
  // Without one of these Meta can't match the event to anyone.
  if (!email && !phone && !fbc) return null
  const data: MetaUserData = { external_id: [sha256(input.customerId)] }
  if (email) data.em = [sha256(email)]
  if (phone) {
    data.ph = [sha256(phone)]
    if (phone.startsWith('92')) data.country = [sha256('pk')]
  }
  if (fbc) data.fbc = fbc
  return data
}

export type MetaServerEvent = {
  event_name: string
  event_time: number
  event_id: string
  action_source: 'chat' | 'physical_store'
  user_data: MetaUserData
  custom_data?: Record<string, unknown>
}

function graphUrl(pixelId: string): string {
  return `https://graph.facebook.com/${getEnv().WHATSAPP_GRAPH_VERSION}/${encodeURIComponent(pixelId)}/events`
}

type PostResult = { ok: true; received: number } | { ok: false; error: string; authError: boolean }

export async function postMetaEvents(
  config: { pixelId: string; accessToken: string; testEventCode?: string | null },
  events: MetaServerEvent[],
  fetchImpl: typeof fetch = fetch
): Promise<PostResult> {
  const body = new URLSearchParams({ data: JSON.stringify(events), access_token: config.accessToken })
  if (config.testEventCode) body.set('test_event_code', config.testEventCode)
  try {
    const res = await fetchImpl(graphUrl(config.pixelId), {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(10_000),
    })
    const json = (await res.json().catch(() => null)) as
      | { events_received?: number; error?: { message?: string; code?: number } }
      | null
    if (res.ok) return { ok: true, received: json?.events_received ?? events.length }
    const code = json?.error?.code
    return {
      ok: false,
      error: (json?.error?.message ?? `HTTP ${res.status}`).slice(0, 300),
      // 190: bad or expired token. 100 with a pixel id Meta can't find, or 10/200: no permission.
      authError: code === 190 || code === 10 || code === 200 || res.status === 401 || res.status === 403,
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), authError: false }
  }
}

/** Copy new reportable events into the delivery queue for active configs. */
export async function queueMetaEvents(now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - MAX_AGE_MS)
  const types = Prisma.join(META_EVENT_TYPES.map((t) => Prisma.sql`${t}::"LeadConversionEventType"`))
  return client.$executeRaw`
    INSERT INTO "MetaConversionDelivery" ("domainId", "conversionEventId", "eventName", "updatedAt")
    SELECT e."domainId", e."id", e."eventType"::text, now()
    FROM "LeadConversionEvent" e
    JOIN "MetaConversionsConfig" c ON c."domainId" = e."domainId" AND c."isActive"
    JOIN "Lead" l ON l."id" = e."leadId"
    JOIN "ChatRoom" r ON r."id" = l."roomId" AND r."channel" = 'WIDGET'
    WHERE e."eventType" IN (${types})
      AND e."leadId" IS NOT NULL
      AND e."occurredAt" >= ${since.toISOString()}::timestamp
    ON CONFLICT ("conversionEventId") DO NOTHING
  `
}

/** Claim a batch; rows another run left PROCESSING for too long are retried. */
async function claimDeliveries(now: Date): Promise<string[]> {
  const stale = new Date(now.getTime() - STALE_PROCESSING_MS)
  const rows = await client.$queryRaw<Array<{ id: string }>>`
    UPDATE "MetaConversionDelivery" SET "status" = 'PROCESSING', "updatedAt" = now()
    WHERE "id" IN (
      SELECT "id" FROM "MetaConversionDelivery"
      WHERE "status" = 'PENDING'
         OR ("status" = 'PROCESSING' AND "updatedAt" < ${stale.toISOString()}::timestamp)
      ORDER BY "createdAt"
      LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id"
  `
  return rows.map((r) => r.id)
}

export type MetaSendResult = { queued: number; sent: number; skipped: number; failed: number }

/** Queue and send. Called by the communications cron. */
export async function runMetaConversions(input: { now?: Date; fetchImpl?: typeof fetch } = {}): Promise<MetaSendResult> {
  const now = input.now ?? new Date()
  const queued = await queueMetaEvents(now)
  const result: MetaSendResult = { queued, sent: 0, skipped: 0, failed: 0 }
  const ids = await claimDeliveries(now)
  if (ids.length === 0) return result

  const deliveries = await client.metaConversionDelivery.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      domainId: true,
      attempts: true,
      conversionEvent: {
        select: {
          id: true,
          leadId: true,
          eventType: true,
          occurredAt: true,
          lead: {
            select: {
              customerId: true,
              customer: { select: { email: true, phone: true } },
              room: { select: { fbclid: true, createdAt: true } },
              boughtUnits: { select: { price: true } },
            },
          },
        },
      },
    },
  })

  const byDomain = new Map<string, typeof deliveries>()
  for (const d of deliveries) byDomain.set(d.domainId, [...(byDomain.get(d.domainId) ?? []), d])

  for (const [domainId, rows] of byDomain) {
    const config = await client.metaConversionsConfig.findUnique({ where: { domainId } })
    const token = config?.isActive ? decryptSecret(domainId, config.accessTokenCiphertext) : null
    if (!config || !token) {
      // Turned off (or the token can't be read) after these were queued.
      await client.metaConversionDelivery.updateMany({
        where: { id: { in: rows.map((r) => r.id) } },
        data: { status: 'SKIPPED', lastError: config?.isActive ? 'Access token unreadable' : 'Meta reporting is off' },
      })
      result.skipped += rows.length
      continue
    }
    if (config.lastErrorAt && now.getTime() - config.lastErrorAt.getTime() < RETRY_AFTER_MS) {
      // Failed recently (often a bad token): put them back and try again later.
      await client.metaConversionDelivery.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: 'PENDING' } })
      continue
    }

    const events: MetaServerEvent[] = []
    const sendIds: string[] = []
    const skip: Array<{ id: string; reason: string }> = []
    for (const row of rows) {
      const event = row.conversionEvent
      const meta = META_EVENTS[event.eventType]
      const lead = event.lead
      if (!meta || !lead) {
        skip.push({ id: row.id, reason: 'Not a reportable event' })
        continue
      }
      if (now.getTime() - event.occurredAt.getTime() > MAX_AGE_MS) {
        skip.push({ id: row.id, reason: 'Older than 7 days' })
        continue
      }
      const userData = userDataFor({
        customerId: lead.customerId,
        email: lead.customer.email,
        phone: lead.customer.phone,
        fbclid: lead.room.fbclid,
        roomCreatedAt: lead.room.createdAt,
      })
      if (!userData) {
        skip.push({ id: row.id, reason: 'No email, phone or ad click to match' })
        continue
      }
      const value = lead.boughtUnits.reduce((sum, u) => sum + Number(u.price), 0)
      // Meta needs a value on Purchase; a sale without a unit price goes as "Sale".
      const name = meta.name === 'Purchase' && value <= 0 ? 'Sale' : meta.name
      events.push({
        event_name: name,
        event_time: Math.floor(event.occurredAt.getTime() / 1000),
        // Per lead and stage, so a lead that goes back and forth between stages
        // is still one Schedule / SiteVisit / Purchase for Meta.
        event_id: `${event.leadId}:${meta.name}`,
        action_source: meta.actionSource,
        user_data: userData,
        ...(name === 'Purchase' ? { custom_data: { currency: 'PKR', value } } : {}),
      })
      sendIds.push(row.id)
    }

    for (const s of skip) {
      await client.metaConversionDelivery.update({ where: { id: s.id }, data: { status: 'SKIPPED', lastError: s.reason } })
    }
    result.skipped += skip.length
    if (events.length === 0) continue

    const res = await postMetaEvents({ pixelId: config.pixelId, accessToken: token, testEventCode: config.testEventCode }, events, input.fetchImpl)
    if (res.ok) {
      const names = new Map(events.map((e, i) => [sendIds[i], e.event_name]))
      await client.$transaction([
        ...sendIds.map((id) =>
          client.metaConversionDelivery.update({
            where: { id },
            data: { status: 'SENT', sentAt: now, eventName: names.get(id)!, attempts: { increment: 1 }, lastError: null },
          })
        ),
        client.metaConversionsConfig.update({ where: { domainId }, data: { lastSentAt: now, lastError: null, lastErrorAt: null } }),
      ])
      result.sent += sendIds.length
    } else {
      logger.warn('meta conversions batch failed', { domainId, error: res.error })
      for (const row of rows.filter((r) => sendIds.includes(r.id))) {
        const attempts = row.attempts + 1
        // A bad token won't fix itself on retry; keep the events queued
        // (until they age out) so they go once the owner fixes it.
        const giveUp = !res.authError && attempts >= MAX_ATTEMPTS
        await client.metaConversionDelivery.update({
          where: { id: row.id },
          data: { status: giveUp ? 'FAILED' : 'PENDING', attempts, lastError: res.error },
        })
        if (giveUp) result.failed++
      }
      await client.metaConversionsConfig.update({ where: { domainId }, data: { lastError: res.error, lastErrorAt: now } })
    }
  }
  return result
}

/** A test event that shows only in Events Manager → Test events. */
export async function sendMetaTestEvent(
  domainId: string,
  testEventCode: string,
  fetchImpl?: typeof fetch
): Promise<PostResult> {
  const config = await client.metaConversionsConfig.findUnique({ where: { domainId } })
  const token = config ? decryptSecret(domainId, config.accessTokenCiphertext) : null
  if (!config || !token) return { ok: false, error: 'Save the pixel ID and access token first.', authError: false }
  const now = new Date()
  return postMetaEvents(
    { pixelId: config.pixelId, accessToken: token, testEventCode },
    [
      {
        event_name: 'Lead',
        event_time: Math.floor(now.getTime() / 1000),
        event_id: `realchat-test-${now.getTime()}`,
        action_source: 'chat',
        user_data: { external_id: [sha256(`realchat-test:${domainId}`)] },
      },
    ],
    fetchImpl
  )
}

export type AdResultRow = {
  campaign: string
  leads: number
  visitsBooked: number
  visitsDone: number
  sales: number
  /** Whole rupees, or null when nobody entered it. */
  spend: number | null
}

/**
 * Every campaign since it started (last ad touch before the lead), with what
 * was spent on it. All-time because spend is entered per campaign, not per day.
 * Leads with no campaign are left out: this table is about paid ads.
 */
export async function getAdResults(domainId: string): Promise<AdResultRow[]> {
  const [rows, spends] = await Promise.all([
    client.$queryRaw<Array<{ campaign: string; leads: number; booked: number; done: number; sales: number }>>`
      SELECT
        a."lastCampaign" AS "campaign",
        COUNT(*)::int AS "leads",
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "LeadConversionEvent" e WHERE e."leadId" = l."id" AND e."eventType" = 'SITE_VISIT_SCHEDULED'))::int AS "booked",
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "LeadConversionEvent" e WHERE e."leadId" = l."id" AND e."eventType" = 'SITE_VISIT_COMPLETED'))::int AS "done",
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "LeadConversionEvent" e WHERE e."leadId" = l."id" AND e."eventType" = 'LEAD_CONVERTED'))::int AS "sales"
      FROM "Lead" l
      JOIN "LeadAttribution" a ON a."leadId" = l."id"
      WHERE l."domainId" = ${domainId}::uuid AND a."lastCampaign" IS NOT NULL AND a."lastCampaign" <> ''
      GROUP BY a."lastCampaign"
    `,
    client.campaignSpend.findMany({ where: { domainId }, select: { campaign: true, amount: true } }),
  ])
  const spendBy = new Map(spends.map((s) => [s.campaign, Number(s.amount)]))
  const out: AdResultRow[] = rows.map((r) => ({
    campaign: r.campaign,
    leads: r.leads,
    visitsBooked: r.booked,
    visitsDone: r.done,
    sales: r.sales,
    spend: spendBy.get(r.campaign) ?? null,
  }))
  // Spend entered for a campaign that has no leads yet still shows (that is the point).
  for (const [campaign, amount] of spendBy) {
    if (!out.some((r) => r.campaign === campaign)) {
      out.push({ campaign, leads: 0, visitsBooked: 0, visitsDone: 0, sales: 0, spend: amount })
    }
  }
  return out.sort((a, b) => b.visitsDone - a.visitsDone || b.leads - a.leads || a.campaign.localeCompare(b.campaign))
}
