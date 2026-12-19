'use server'

import { z } from 'zod'
import { action } from '@/lib/action'
import { requireResourceAccess } from '@/lib/auth'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { MAX_HOLD_DAYS, type UnitInput } from '@/lib/units'
import { availableWhere, createUnit, deleteUnit, importUnits, listUnits, setUnitStatus, updateUnit } from '@/server/units'

const Id = z.string().uuid()


/** Any member: the team needs to see what is free. */
export const onGetUnits = async (projectId: string) =>
  action(async () => {
    const { domainId, membership } = await requireResourceAccess('project', Id.parse(projectId), 'AGENT')
    const data = await listUnits(domainId, projectId)
    return { ...data, canManage: membership.role === 'OWNER' }
  })

/** OWNER: the price list is the company's. */
export const onCreateUnit = async (projectId: string, input: UnitInput) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('project', Id.parse(projectId), 'OWNER')
    return createUnit(domainId, projectId, input)
  })

export const onUpdateUnit = async (unitId: string, input: UnitInput) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('propertyUnit', Id.parse(unitId), 'OWNER')
    await updateUnit(domainId, unitId, input)
    return { saved: true }
  })

export const onDeleteUnit = async (unitId: string) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('propertyUnit', Id.parse(unitId), 'OWNER')
    await deleteUnit(domainId, unitId)
    return { deleted: true }
  })

export const onImportUnits = async (projectId: string, csv: string, commit: boolean) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('project', Id.parse(projectId), 'OWNER')
    if (typeof csv !== 'string') throw new HttpError(400, 'VALIDATION')
    return importUnits(domainId, projectId, csv, commit === true)
  })

const StatusChange = z.discriminatedUnion('status', [
  z.object({ status: z.literal('AVAILABLE') }),
  z.object({ status: z.literal('ON_HOLD'), leadId: Id.nullable().optional(), days: z.number().int().min(1).max(MAX_HOLD_DAYS) }),
  z.object({ status: z.literal('SOLD'), leadId: Id.nullable().optional() }),
])

/** Any member can hold a unit for a buyer or record a sale; owners too can release. */
export const onSetUnitStatus = async (unitId: string, change: z.input<typeof StatusChange>) =>
  action(async () => {
    const { domainId, user, membership } = await requireResourceAccess('propertyUnit', Id.parse(unitId), 'AGENT')
    return setUnitStatus({ domainId, unitId, actorUserId: user.id, role: membership.role, change: StatusChange.parse(change) })
  })

/** Leads to hold or sell a unit for: this project's open leads first, then the rest, by name or phone. */
export const onSearchLeadsForUnit = async (projectId: string, query: string) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('project', Id.parse(projectId), 'AGENT')
    const q = z.string().trim().max(80).parse(query)
    const leads = await client.lead.findMany({
      where: {
        domainId,
        status: { notIn: ['CONVERTED', 'LOST'] },
        ...(q
          ? { customer: { OR: [{ name: { contains: q, mode: 'insensitive' } }, { phone: { contains: q.replace(/\D/g, '') || q } }] } }
          : {}),
      },
      select: { id: true, status: true, projectId: true, customer: { select: { name: true, phone: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    })
    return {
      leads: leads
        .sort((a, b) => Number(b.projectId === projectId) - Number(a.projectId === projectId))
        .map((l) => ({ id: l.id, status: l.status, name: l.customer.name ?? l.customer.phone ?? 'Unnamed buyer', phone: l.customer.phone })),
    }
  })

/** Available units of a project, to start a payment plan from one. */
export const onGetAvailableUnits = async (projectId: string) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('project', Id.parse(projectId), 'AGENT')
    const now = new Date()
    const units = await client.propertyUnit.findMany({
      where: { domainId, projectId, ...availableWhere(now) },
      select: { id: true, code: true, kind: true, bedrooms: true, size: true, floor: true, block: true, price: true, features: true },
      orderBy: [{ block: 'asc' }, { code: 'asc' }],
      take: 500,
    })
    return { units: units.map((u) => ({ ...u, price: Number(u.price) })) }
  })
