import 'server-only'
import { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { resolveAnalyticsRange, type AnalyticsRange } from '@/lib/analytics-range'

export type AnalyticsTouch = 'first' | 'last'
export type AttributionDimension = 'source' | 'medium' | 'campaign'

export type AttributionReportRow = {
  key: string
  leads: number
  qualified: number
  siteVisitsScheduled: number
  siteVisitsCompleted: number
  converted: number
  lost: number
  conversionRate: number
}

export type ProjectReportRow = {
  projectId: string
  name: string
  conversations: number
  leads: number
  qualified: number
  siteVisitsScheduled: number
  converted: number
  lost: number
  conversionRate: number
}

export type LandingPageRow = {
  path: string
  conversations: number
  leads: number
  qualified: number
  converted: number
}

export type AnalyticsOverview = {
  conversations: number
  capturedLeads: number
  qualifiedLeads: number
  siteVisitsScheduled: number
  siteVisitsCompleted: number
  convertedLeads: number
  lostLeads: number
  conversionRate: number
}

export type AnalyticsPayload = {
  range: {
    preset: AnalyticsRange['preset']
    from: string
    to: string
    timezone: string
    label: string
  }
  touch: AnalyticsTouch
  overview: AnalyticsOverview
  bySource: AttributionReportRow[]
  byMedium: AttributionReportRow[]
  byCampaign: AttributionReportRow[]
  campaigns: AttributionReportRow[]
  campaignOptions: string[]
  projects: ProjectReportRow[]
  landingPages: LandingPageRow[]
}

type RawReportRow = {
  key: string
  leads: number
  qualified: number
  scheduled: number
  completed: number
  converted: number
  lost: number
}

type RawProjectRow = {
  projectId: string
  name: string
  conversations: number
  leads: number
  qualified: number
  scheduled: number
  converted: number
  lost: number
}

type RawLandingRow = {
  path: string
  conversations: number
  leads: number
  qualified: number
  converted: number
}

const ATTRIBUTION_COLUMNS: Record<
  AnalyticsTouch,
  Record<AttributionDimension, string>
> = {
  first: {
    source: 'a."firstSource"',
    medium: 'a."firstMedium"',
    campaign: 'a."firstCampaign"',
  },
  last: {
    source: 'a."lastSource"',
    medium: 'a."lastMedium"',
    campaign: 'a."lastCampaign"',
  },
}

const LANDING_COLUMNS: Record<AnalyticsTouch, string> = {
  first: 'a."firstLandingPath"',
  last: 'a."lastLandingPath"',
}

function rate(converted: number, captured: number): number {
  if (captured <= 0) return 0
  return Math.round((converted / captured) * 1000) / 10
}

/**
 * Prisma DateTime columns are `timestamp(3)` without a timezone and store UTC.
 * Binding a JS Date through `$queryRaw` produces a `timestamptz` parameter, so
 * PostgreSQL would reinterpret the column in the session timezone. Casting an
 * explicit UTC ISO string keeps comparisons timezone-independent.
 */
export function utcTimestamp(date: Date) {
  return Prisma.sql`${date.toISOString()}::timestamp`
}

function eventFlagsJoin(domainId: string) {
  return Prisma.sql`
    LEFT JOIN (
      SELECT "leadId",
        BOOL_OR("eventType" = 'LEAD_QUALIFIED') AS qualified,
        BOOL_OR("eventType" = 'SITE_VISIT_SCHEDULED') AS scheduled,
        BOOL_OR("eventType" = 'SITE_VISIT_COMPLETED') AS completed,
        BOOL_OR("eventType" = 'LEAD_CONVERTED') AS converted,
        BOOL_OR("eventType" = 'LEAD_LOST') AS lost
      FROM "LeadConversionEvent"
      WHERE "domainId" = ${domainId}::uuid AND "leadId" IS NOT NULL
      GROUP BY "leadId"
    ) e ON e."leadId" = l."id"
  `
}

async function countRooms(domainId: string, from: Date, to: Date): Promise<number> {
  const rows = await client.$queryRaw<Array<{ count: number }>>`
    SELECT COUNT(*)::int AS count
    FROM "ChatRoom"
    WHERE "domainId" = ${domainId}::uuid
      AND "createdAt" >= ${utcTimestamp(from)} AND "createdAt" < ${utcTimestamp(to)}
  `
  return rows[0]?.count ?? 0
}

async function countCapturedLeads(domainId: string, from: Date, to: Date): Promise<number> {
  const rows = await client.$queryRaw<Array<{ count: number }>>`
    SELECT COUNT(*)::int AS count
    FROM "Lead"
    WHERE "domainId" = ${domainId}::uuid
      AND "createdAt" >= ${utcTimestamp(from)} AND "createdAt" < ${utcTimestamp(to)}
  `
  return rows[0]?.count ?? 0
}

async function countDistinctEventLeads(
  domainId: string,
  eventType: string,
  from: Date,
  to: Date
): Promise<number> {
  const rows = await client.$queryRaw<Array<{ count: number }>>`
    SELECT COUNT(DISTINCT "leadId")::int AS count
    FROM "LeadConversionEvent"
    WHERE "domainId" = ${domainId}::uuid
      AND "eventType" = ${eventType}::"LeadConversionEventType"
      AND "leadId" IS NOT NULL
      AND "occurredAt" >= ${utcTimestamp(from)} AND "occurredAt" < ${utcTimestamp(to)}
  `
  return rows[0]?.count ?? 0
}

export async function getAnalyticsOverview(
  domainId: string,
  from: Date,
  to: Date
): Promise<AnalyticsOverview> {
  const [conversations, capturedLeads, qualifiedLeads, scheduled, completed, converted, lost] =
    await Promise.all([
      countRooms(domainId, from, to),
      countCapturedLeads(domainId, from, to),
      countDistinctEventLeads(domainId, 'LEAD_QUALIFIED', from, to),
      countDistinctEventLeads(domainId, 'SITE_VISIT_SCHEDULED', from, to),
      countDistinctEventLeads(domainId, 'SITE_VISIT_COMPLETED', from, to),
      countDistinctEventLeads(domainId, 'LEAD_CONVERTED', from, to),
      countDistinctEventLeads(domainId, 'LEAD_LOST', from, to),
    ])

  return {
    conversations,
    capturedLeads,
    qualifiedLeads,
    siteVisitsScheduled: scheduled,
    siteVisitsCompleted: completed,
    convertedLeads: converted,
    lostLeads: lost,
    conversionRate: rate(converted, capturedLeads),
  }
}

function attributionLabel(dimension: AttributionDimension, column: string) {
  const raw = Prisma.raw(column)
  if (dimension === 'source') {
    return Prisma.sql`
      CASE
        WHEN a."leadId" IS NULL THEN 'Unattributed'
        WHEN NULLIF(BTRIM(${raw}), '') IS NULL THEN 'Direct'
        ELSE BTRIM(${raw})
      END
    `
  }
  return Prisma.sql`
    CASE
      WHEN a."leadId" IS NULL THEN 'Unattributed'
      WHEN NULLIF(BTRIM(${raw}), '') IS NULL THEN 'Unattributed'
      ELSE BTRIM(${raw})
    END
  `
}

/**
 * Lead-cohort report: every captured lead in the period, grouped by the chosen
 * first/last-touch dimension. Qualified/site-visit/converted flags come from the
 * append-only event log, so the numbers agree with the funnel definition.
 * Leads with no attribution row are retained as `Unattributed`.
 */
export async function getAttributionReport(input: {
  domainId: string
  from: Date
  to: Date
  touch: AnalyticsTouch
  dimension: AttributionDimension
  campaign?: string
}): Promise<AttributionReportRow[]> {
  const column = ATTRIBUTION_COLUMNS[input.touch][input.dimension]
  const label = attributionLabel(input.dimension, column)
  const campaignColumn = Prisma.raw(ATTRIBUTION_COLUMNS[input.touch].campaign)
  const campaignFilter = input.campaign
    ? Prisma.sql`AND ${campaignColumn} = ${input.campaign}`
    : Prisma.empty

  const rows = await client.$queryRaw<RawReportRow[]>(Prisma.sql`
    SELECT
      ${label} AS "key",
      COUNT(*)::int AS "leads",
      COALESCE(SUM(CASE WHEN e.qualified THEN 1 ELSE 0 END), 0)::int AS "qualified",
      COALESCE(SUM(CASE WHEN e.scheduled THEN 1 ELSE 0 END), 0)::int AS "scheduled",
      COALESCE(SUM(CASE WHEN e.completed THEN 1 ELSE 0 END), 0)::int AS "completed",
      COALESCE(SUM(CASE WHEN e.converted THEN 1 ELSE 0 END), 0)::int AS "converted",
      COALESCE(SUM(CASE WHEN e.lost THEN 1 ELSE 0 END), 0)::int AS "lost"
    FROM "Lead" l
    LEFT JOIN "LeadAttribution" a ON a."leadId" = l."id"
    ${eventFlagsJoin(input.domainId)}
    WHERE l."domainId" = ${input.domainId}::uuid
      AND l."createdAt" >= ${utcTimestamp(input.from)} AND l."createdAt" < ${utcTimestamp(input.to)}
      ${campaignFilter}
    GROUP BY 1
    ORDER BY 2 DESC, 1 ASC
  `)

  return rows.map((row) => ({
    key: row.key,
    leads: row.leads,
    qualified: row.qualified,
    siteVisitsScheduled: row.scheduled,
    siteVisitsCompleted: row.completed,
    converted: row.converted,
    lost: row.lost,
    conversionRate: rate(row.converted, row.leads),
  }))
}

async function getProjectLeadRows(
  domainId: string,
  from: Date,
  to: Date
): Promise<RawProjectRow[]> {
  return client.$queryRaw<RawProjectRow[]>(Prisma.sql`
    SELECT
      COALESCE(p."id"::text, '__unassigned__') AS "projectId",
      COALESCE(p."name", 'Unassigned') AS "name",
      0 AS "conversations",
      COUNT(*)::int AS "leads",
      COALESCE(SUM(CASE WHEN e.qualified THEN 1 ELSE 0 END), 0)::int AS "qualified",
      COALESCE(SUM(CASE WHEN e.scheduled THEN 1 ELSE 0 END), 0)::int AS "scheduled",
      COALESCE(SUM(CASE WHEN e.converted THEN 1 ELSE 0 END), 0)::int AS "converted",
      COALESCE(SUM(CASE WHEN e.lost THEN 1 ELSE 0 END), 0)::int AS "lost"
    FROM "Lead" l
    LEFT JOIN "RealEstateProject" p ON p."id" = l."projectId"
    ${eventFlagsJoin(domainId)}
    WHERE l."domainId" = ${domainId}::uuid
      AND l."createdAt" >= ${utcTimestamp(from)} AND l."createdAt" < ${utcTimestamp(to)}
    GROUP BY p."id", p."name"
  `)
}

async function getProjectConversationRows(
  domainId: string,
  from: Date,
  to: Date
): Promise<Array<{ projectId: string; name: string; conversations: number }>> {
  return client.$queryRaw`
    SELECT
      COALESCE(p."id"::text, '__unassigned__') AS "projectId",
      COALESCE(p."name", 'Unassigned') AS "name",
      COUNT(*)::int AS "conversations"
    FROM "ChatRoom" r
    LEFT JOIN "RealEstateProject" p ON p."id" = r."projectId"
    WHERE r."domainId" = ${domainId}::uuid
      AND r."createdAt" >= ${utcTimestamp(from)} AND r."createdAt" < ${utcTimestamp(to)}
    GROUP BY p."id", p."name"
  `
}

function emptyProject(projectId: string, name: string): ProjectReportRow {
  return {
    projectId,
    name,
    conversations: 0,
    leads: 0,
    qualified: 0,
    siteVisitsScheduled: 0,
    converted: 0,
    lost: 0,
    conversionRate: 0,
  }
}

/**
 * Project performance for the period. Includes conversations and leads, and
 * keeps an explicit unassigned bucket for both sides of the join.
 */
export async function getProjectReport(
  domainId: string,
  from: Date,
  to: Date
): Promise<ProjectReportRow[]> {
  const [leadRows, conversationRows] = await Promise.all([
    getProjectLeadRows(domainId, from, to),
    getProjectConversationRows(domainId, from, to),
  ])

  const merged = new Map<string, ProjectReportRow>()

  for (const row of conversationRows) {
    const existing = merged.get(row.projectId) ?? emptyProject(row.projectId, row.name)
    existing.conversations = row.conversations
    merged.set(row.projectId, existing)
  }

  for (const row of leadRows) {
    const existing = merged.get(row.projectId) ?? emptyProject(row.projectId, row.name)
    existing.leads = row.leads
    existing.qualified = row.qualified
    existing.siteVisitsScheduled = row.scheduled
    existing.converted = row.converted
    existing.lost = row.lost
    existing.conversionRate = rate(row.converted, row.leads)
    merged.set(row.projectId, existing)
  }

  return [...merged.values()].sort(
    (a, b) =>
      b.conversations + b.leads - (a.conversations + a.leads) ||
      a.name.localeCompare(b.name)
  )
}

async function getLandingLeadRows(
  domainId: string,
  from: Date,
  to: Date,
  touch: AnalyticsTouch
): Promise<Array<{ path: string; leads: number; qualified: number; converted: number }>> {
  const raw = Prisma.raw(LANDING_COLUMNS[touch])
  return client.$queryRaw(Prisma.sql`
    SELECT
      CASE
        WHEN a."leadId" IS NULL THEN 'Unattributed'
        WHEN NULLIF(BTRIM(${raw}), '') IS NULL THEN 'Unattributed'
        ELSE BTRIM(${raw})
      END AS "path",
      COUNT(*)::int AS "leads",
      COALESCE(SUM(CASE WHEN e.qualified THEN 1 ELSE 0 END), 0)::int AS "qualified",
      COALESCE(SUM(CASE WHEN e.converted THEN 1 ELSE 0 END), 0)::int AS "converted"
    FROM "Lead" l
    LEFT JOIN "LeadAttribution" a ON a."leadId" = l."id"
    ${eventFlagsJoin(domainId)}
    WHERE l."domainId" = ${domainId}::uuid
      AND l."createdAt" >= ${utcTimestamp(from)} AND l."createdAt" < ${utcTimestamp(to)}
    GROUP BY 1
  `) as Promise<Array<{ path: string; leads: number; qualified: number; converted: number }>>
}

/**
 * Landing page performance. Conversations group on the normalized path stored
 * at session creation; captured leads group on the attribution snapshot. Both
 * sides are merged so a page can show interest without a captured lead.
 */
export async function getLandingPageReport(
  domainId: string,
  from: Date,
  to: Date,
  touch: AnalyticsTouch
): Promise<LandingPageRow[]> {
  const [leadRows, conversationRows] = await Promise.all([
    getLandingLeadRows(domainId, from, to, touch),
    client.$queryRaw<Array<{ path: string; conversations: number }>>`
      SELECT
        COALESCE(NULLIF(BTRIM("landingPath"), ''), 'Unattributed') AS "path",
        COUNT(*)::int AS "conversations"
      FROM "ChatRoom"
      WHERE "domainId" = ${domainId}::uuid
        AND "createdAt" >= ${utcTimestamp(from)} AND "createdAt" < ${utcTimestamp(to)}
      GROUP BY 1
    `,
  ])

  const merged = new Map<string, LandingPageRow>()

  for (const row of conversationRows) {
    merged.set(row.path, {
      path: row.path,
      conversations: row.conversations,
      leads: 0,
      qualified: 0,
      converted: 0,
    })
  }

  for (const row of leadRows) {
    const existing =
      merged.get(row.path) ?? { path: row.path, conversations: 0, leads: 0, qualified: 0, converted: 0 }
    existing.leads = row.leads
    existing.qualified = row.qualified
    existing.converted = row.converted
    merged.set(row.path, existing)
  }

  return [...merged.values()].sort(
    (a, b) =>
      b.conversations + b.leads - (a.conversations + a.leads) ||
      a.path.localeCompare(b.path)
  )
}

export async function getAnalytics(input: {
  domainId: string
  preset: 'today' | 'last7' | 'last30' | 'month' | 'custom'
  from?: string
  to?: string
  touch?: AnalyticsTouch
  campaign?: string
}): Promise<AnalyticsPayload> {
  const domain = await client.domain.findUnique({
    where: { id: input.domainId },
    select: { timezone: true },
  })
  if (!domain) throw new HttpError(404, 'DOMAIN_NOT_FOUND')

  let range: AnalyticsRange
  try {
    range = resolveAnalyticsRange({
      preset: input.preset,
      timezone: domain.timezone,
      from: input.from,
      to: input.to,
    })
  } catch (error) {
    const code = error instanceof Error ? error.message : 'INVALID_DATE_RANGE'
    throw new HttpError(400, code)
  }

  const touch: AnalyticsTouch = input.touch ?? 'last'

  const [overview, bySource, byMedium, byCampaign, projects, landingPages] = await Promise.all([
    getAnalyticsOverview(input.domainId, range.from, range.to),
    getAttributionReport({
      domainId: input.domainId,
      from: range.from,
      to: range.to,
      touch,
      dimension: 'source',
      campaign: input.campaign,
    }),
    getAttributionReport({
      domainId: input.domainId,
      from: range.from,
      to: range.to,
      touch,
      dimension: 'medium',
      campaign: input.campaign,
    }),
    getAttributionReport({
      domainId: input.domainId,
      from: range.from,
      to: range.to,
      touch,
      dimension: 'campaign',
    }),
    getProjectReport(input.domainId, range.from, range.to),
    getLandingPageReport(input.domainId, range.from, range.to, touch),
  ])

  const campaignOptions = byCampaign
    .map((row) => row.key)
    .filter((key) => key !== 'Unattributed' && key !== 'Direct')

  return {
    range: {
      preset: range.preset,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      timezone: range.timezone,
      label: range.label,
    },
    touch,
    overview,
    bySource,
    byMedium,
    byCampaign,
    campaigns: input.campaign
      ? byCampaign.filter((row) => row.key === input.campaign)
      : byCampaign,
    campaignOptions,
    projects,
    landingPages,
  }
}
