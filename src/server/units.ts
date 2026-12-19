import 'server-only'
import { Prisma, type UnitStatus } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { csvRecords } from '@/lib/csv'
import { MAX_HOLD_DAYS, UnitInputSchema, UNIT_STATUSES, unitTitle, type UnitData, type UnitInput } from '@/lib/units'
import { changeLeadStatus } from '@/server/leads'
import type { ImportReport } from '@/server/imports'

/**
 * Unit inventory for a project. Status changes are single conditional
 * updates, so two people (or the team and a buyer's booking) can never both
 * hold or sell the same unit.
 */

const DAY = 86_400_000
const MAX_IMPORT_ROWS = 2000
const MAX_IMPORT_BYTES = 2_000_000

const UNIT_SELECT = {
  id: true,
  code: true,
  kind: true,
  bedrooms: true,
  size: true,
  floor: true,
  block: true,
  price: true,
  status: true,
  features: true,
  floorPlanUrl: true,
  heldUntil: true,
  soldAt: true,
  updatedAt: true,
  heldFor: { select: { id: true, customer: { select: { name: true, phone: true } } } },
  soldTo: { select: { id: true, customer: { select: { name: true, phone: true } } } },
} satisfies Prisma.PropertyUnitSelect

export type UnitRow = Prisma.PropertyUnitGetPayload<{ select: typeof UNIT_SELECT }>

/** Expired holds read as available, everywhere. */
export const availableWhere = (now: Date): Prisma.PropertyUnitWhereInput => ({
  OR: [{ status: 'AVAILABLE' }, { status: 'ON_HOLD', heldUntil: { lte: now } }],
})

async function projectOf(domainId: string, projectId: string) {
  const project = await client.realEstateProject.findFirst({
    where: { id: projectId, domainId },
    select: { id: true, name: true, currency: true, status: true },
  })
  if (!project) throw new HttpError(404, 'PROJECT_NOT_FOUND')
  return project
}

export async function listUnits(domainId: string, projectId: string, now = new Date()) {
  const project = await projectOf(domainId, projectId)
  const units = await client.propertyUnit.findMany({
    where: { domainId, projectId },
    select: UNIT_SELECT,
    orderBy: [{ block: 'asc' }, { code: 'asc' }],
    take: 5000,
  })
  const rows = units.map((u) => ({
    ...u,
    price: Number(u.price),
    // An expired hold is shown, and acts, as available.
    status: (u.status === 'ON_HOLD' && u.heldUntil && u.heldUntil <= now ? 'AVAILABLE' : u.status) as UnitStatus,
  }))
  const counts = Object.fromEntries(UNIT_STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length])) as Record<UnitStatus, number>
  return { project, units: rows, counts }
}

/** Available units and the lowest available price for each project, for the projects page and the AI. */
export async function unitSummaryByProject(domainId: string, now = new Date()) {
  const [all, free] = await Promise.all([
    client.propertyUnit.groupBy({ by: ['projectId'], where: { domainId }, _count: { _all: true } }),
    client.propertyUnit.groupBy({
      by: ['projectId'],
      where: { domainId, ...availableWhere(now) },
      _count: { _all: true },
      _min: { price: true },
    }),
  ])
  return new Map(
    all.map((a) => {
      const f = free.find((x) => x.projectId === a.projectId)
      return [a.projectId, { total: a._count._all, available: f?._count._all ?? 0, availableFrom: f?._min.price != null ? Number(f._min.price) : null }]
    })
  )
}

function isUnique(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
}

function values(data: UnitData) {
  return {
    code: data.code,
    kind: data.kind,
    bedrooms: data.bedrooms ?? null,
    size: data.size ?? null,
    floor: data.floor ?? null,
    block: data.block ?? null,
    price: BigInt(data.price),
    features: data.features ?? null,
    floorPlanUrl: data.floorPlanUrl ?? null,
  }
}

export async function createUnit(domainId: string, projectId: string, input: UnitInput) {
  await projectOf(domainId, projectId)
  const data = UnitInputSchema.parse(input)
  try {
    const unit = await client.propertyUnit.create({
      data: { domainId, projectId, ...values(data), status: data.status === 'SOLD' ? 'SOLD' : 'AVAILABLE', soldAt: data.status === 'SOLD' ? new Date() : null },
      select: { id: true },
    })
    return unit
  } catch (error) {
    if (isUnique(error)) throw new HttpError(409, 'UNIT_CODE_TAKEN')
    throw error
  }
}

/** Edits details only; status changes go through `setUnitStatus`. */
export async function updateUnit(domainId: string, unitId: string, input: UnitInput) {
  const data = UnitInputSchema.parse(input)
  try {
    const { count } = await client.propertyUnit.updateMany({ where: { id: unitId, domainId }, data: values(data) })
    if (!count) throw new HttpError(404, 'UNIT_NOT_FOUND')
  } catch (error) {
    if (isUnique(error)) throw new HttpError(409, 'UNIT_CODE_TAKEN')
    throw error
  }
}

export async function deleteUnit(domainId: string, unitId: string) {
  const { count } = await client.propertyUnit.deleteMany({ where: { id: unitId, domainId } })
  if (!count) throw new HttpError(404, 'UNIT_NOT_FOUND')
}

export type StatusChange =
  | { status: 'AVAILABLE' }
  | { status: 'ON_HOLD'; leadId?: string | null; days: number }
  | { status: 'SOLD'; leadId?: string | null }

/**
 * Hold, sell or release a unit. A hold or sale only succeeds on a unit that is
 * free (or held for the same buyer); the check and the write are one
 * statement. Selling to a lead in Negotiation marks the lead Won.
 */
export async function setUnitStatus(input: {
  domainId: string
  unitId: string
  actorUserId: string
  role: 'OWNER' | 'AGENT'
  change: StatusChange
  now?: Date
}) {
  const now = input.now ?? new Date()
  const { domainId, unitId, change } = input
  const unit = await client.propertyUnit.findFirst({
    where: { id: unitId, domainId },
    select: { id: true, code: true, kind: true, bedrooms: true, block: true, floor: true, price: true, heldForLeadId: true, projectId: true },
  })
  if (!unit) throw new HttpError(404, 'UNIT_NOT_FOUND')

  const leadId = 'leadId' in change ? change.leadId ?? null : null
  const lead = leadId
    ? await client.lead.findFirst({ where: { id: leadId, domainId }, select: { id: true, status: true } })
    : null
  if (leadId && !lead) throw new HttpError(404, 'LEAD_NOT_FOUND')

  if (change.status === 'AVAILABLE') {
    await client.propertyUnit.updateMany({
      where: { id: unitId, domainId },
      data: { status: 'AVAILABLE', heldForLeadId: null, heldUntil: null, soldToLeadId: null, soldAt: null },
    })
    return { status: 'AVAILABLE' as const }
  }

  // Free, an expired hold, or already held for this same buyer.
  const claimable: Prisma.PropertyUnitWhereInput = {
    id: unitId,
    domainId,
    OR: [...(availableWhere(now).OR ?? []), ...(lead ? [{ status: 'ON_HOLD' as const, heldForLeadId: lead.id }] : []), ...(change.status === 'SOLD' ? [{ status: 'ON_HOLD' as const, heldForLeadId: null }] : [])],
  }

  const title = unitTitle(unit)
  if (change.status === 'ON_HOLD') {
    const days = Math.min(Math.max(Math.round(change.days), 1), MAX_HOLD_DAYS)
    const heldUntil = new Date(now.getTime() + days * DAY)
    const { count } = await client.propertyUnit.updateMany({
      where: claimable,
      data: { status: 'ON_HOLD', heldForLeadId: lead?.id ?? null, heldUntil, soldToLeadId: null, soldAt: null },
    })
    if (!count) throw new HttpError(409, 'UNIT_NOT_AVAILABLE')
    if (lead) {
      await client.leadActivity.create({
        data: { leadId: lead.id, domainId, actorUserId: input.actorUserId, type: 'UNIT_HELD', metadata: { unitId, unit: title, heldUntil: heldUntil.toISOString() } },
      })
    }
    return { status: 'ON_HOLD' as const, heldUntil }
  }

  const { count } = await client.propertyUnit.updateMany({
    where: claimable,
    data: { status: 'SOLD', soldToLeadId: lead?.id ?? null, soldAt: now, heldForLeadId: null, heldUntil: null },
  })
  if (!count) throw new HttpError(409, 'UNIT_NOT_AVAILABLE')
  let leadWon = false
  if (lead) {
    await client.leadActivity.create({
      data: { leadId: lead.id, domainId, actorUserId: input.actorUserId, type: 'UNIT_SOLD', metadata: { unitId, unit: title, price: Number(unit.price) } },
    })
    if (lead.status === 'NEGOTIATION') {
      await changeLeadStatus({ leadId: lead.id, domainId, actorUserId: input.actorUserId, role: input.role, status: 'CONVERTED', note: `Bought ${title}` })
      leadWon = true
    }
  }
  return { status: 'SOLD' as const, leadWon }
}

const pick = (r: Record<string, string>, ...keys: string[]) => {
  for (const k of keys) if (r[k]?.trim()) return r[k].trim()
  return null
}

/**
 * Columns: code and price (required); kind/type, bedrooms/beds, size/area,
 * floor, block/tower, status (available, on hold, sold), features, floor_plan.
 * Rows match existing units of the project by code and update them. All rows
 * or none, like the projects import.
 */
export async function importUnits(domainId: string, projectId: string, csv: string, commit: boolean): Promise<ImportReport> {
  await projectOf(domainId, projectId)
  const fail = (message: string): ImportReport => ({ total: 0, created: 0, updated: 0, errors: [{ row: 0, message }], committed: false })
  if (new TextEncoder().encode(csv).length > MAX_IMPORT_BYTES) return fail('The file is over 2 MB.')
  const { headers, records } = csvRecords(csv)
  const missing = ['code', 'price'].filter((h) => !headers.includes(h) && !(h === 'code' && (headers.includes('unit') || headers.includes('unit_no'))))
  if (missing.length) return fail(`Missing column: ${missing.join(', ')}.`)
  if (!records.length) return fail('The file has no rows.')
  if (records.length > MAX_IMPORT_ROWS) return fail(`At most ${MAX_IMPORT_ROWS} rows per file.`)

  const existing = await client.propertyUnit.findMany({ where: { domainId, projectId }, select: { id: true, code: true } })
  const byCode = new Map(existing.map((u) => [u.code.toLowerCase(), u.id]))
  const errors: ImportReport['errors'] = []
  const seen = new Set<string>()
  const ops: Array<{ id: string | null; data: UnitData }> = []

  records.forEach((r, i) => {
    const row = i + 2
    const statusRaw = pick(r, 'status')?.toUpperCase().replace(/[\s-]+/g, '_')
    const status = !statusRaw ? 'AVAILABLE' : statusRaw === 'HOLD' || statusRaw === 'RESERVED' || statusRaw === 'BOOKED' ? 'ON_HOLD' : statusRaw
    const parsed = UnitInputSchema.safeParse({
      code: pick(r, 'code', 'unit', 'unit_no') ?? '',
      kind: pick(r, 'kind', 'type', 'category') ?? 'Apartment',
      bedrooms: pick(r, 'bedrooms', 'beds', 'bed') ?? null,
      size: pick(r, 'size', 'area'),
      floor: pick(r, 'floor'),
      block: pick(r, 'block', 'tower', 'building', 'street', 'phase'),
      price: pick(r, 'price', 'amount') ?? '',
      status,
      features: pick(r, 'features', 'notes', 'description'),
      floorPlanUrl: pick(r, 'floor_plan', 'floor_plan_url', 'plan') ?? null,
    })
    if (!parsed.success) {
      return errors.push({ row, message: parsed.error.issues.map((x) => `${x.path.join('.') || 'value'}: ${x.message}`).join('; ') })
    }
    const key = parsed.data.code.toLowerCase()
    if (seen.has(key)) return errors.push({ row, message: `"${parsed.data.code}" appears more than once in the file` })
    seen.add(key)
    ops.push({ id: byCode.get(key) ?? null, data: parsed.data })
  })

  const report: ImportReport = {
    total: records.length,
    created: ops.filter((o) => !o.id).length,
    updated: ops.filter((o) => o.id).length,
    errors,
    committed: false,
  }
  if (!commit || errors.length) return report

  const now = new Date()
  await client.$transaction(
    async (tx) => {
      for (const { id, data } of ops) {
        // A file sets status only as available or sold; holds belong to a buyer and are made on the page.
        const status = data.status === 'SOLD' ? { status: 'SOLD' as const, soldAt: now } : data.status === 'AVAILABLE' ? { status: 'AVAILABLE' as const } : {}
        if (id) await tx.propertyUnit.update({ where: { id }, data: { ...values(data), ...(data.status === 'SOLD' ? status : {}) } })
        else await tx.propertyUnit.create({ data: { domainId, projectId, ...values(data), ...status } })
      }
    },
    { timeout: 60_000 }
  )
  return { ...report, committed: true }
}

export type UnitSearch = {
  projectId?: string | null
  kind?: string | null
  bedrooms?: number | null
  maxPrice?: number | null
  minPrice?: number | null
  limit?: number
}

/** Available units for the AI assistant: public, active projects only, cheapest first. */
export async function findAvailableUnits(domainId: string, search: UnitSearch, now = new Date()) {
  const where: Prisma.PropertyUnitWhereInput = {
    domainId,
    ...availableWhere(now),
    project: { status: 'ACTIVE', isPublic: true },
    ...(search.projectId ? { projectId: search.projectId } : {}),
    ...(search.kind ? { kind: { contains: search.kind, mode: 'insensitive' } } : {}),
    ...(search.bedrooms != null ? { bedrooms: search.bedrooms } : {}),
    ...(search.maxPrice || search.minPrice
      ? { price: { ...(search.maxPrice ? { lte: BigInt(search.maxPrice) } : {}), ...(search.minPrice ? { gte: BigInt(search.minPrice) } : {}) } }
      : {}),
  }
  const [units, total] = await Promise.all([
    client.propertyUnit.findMany({
      where,
      select: {
        code: true,
        kind: true,
        bedrooms: true,
        size: true,
        floor: true,
        block: true,
        price: true,
        features: true,
        floorPlanUrl: true,
        project: { select: { name: true, currency: true } },
      },
      orderBy: [{ price: 'asc' }, { code: 'asc' }],
      take: Math.min(search.limit ?? 8, 20),
    }),
    client.propertyUnit.count({ where }),
  ])
  return { units, total }
}
