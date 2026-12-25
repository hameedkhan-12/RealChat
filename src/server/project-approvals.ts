import 'server-only'

import crypto from 'crypto'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { getEnv } from '@/env'
import { availableWhere } from '@/server/units'
import {
  ApprovalInputSchema,
  isProjectToken,
  MAX_APPROVALS,
  projectPageUrl,
  type ApprovalInput,
  type ApprovalRow,
} from '@/lib/project-approvals'

const SELECT = {
  id: true,
  title: true,
  authority: true,
  reference: true,
  issuedOn: true,
  documentUrl: true,
  verifyUrl: true,
} as const

type Stored = { id: string; title: string; authority: string; reference: string | null; issuedOn: Date | null; documentUrl: string | null; verifyUrl: string | null }

const toRow = (a: Stored): ApprovalRow => ({ ...a, issuedOn: a.issuedOn ? a.issuedOn.toISOString().slice(0, 10) : null })

const appUrl = () => getEnv().NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

/** The approvals page: the project, its documents and its public link. Callers check access. */
export async function listApprovals(domainId: string, projectId: string) {
  const project = await client.realEstateProject.findFirst({
    where: { id: projectId, domainId },
    select: { id: true, name: true, status: true, isPublic: true, shareToken: true },
  })
  if (!project) throw new HttpError(404, 'NOT_FOUND')
  const approvals = await client.projectApproval.findMany({
    where: { domainId, projectId },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: SELECT,
  })
  return {
    project: { id: project.id, name: project.name, status: project.status, isPublic: project.isPublic },
    pageUrl: project.shareToken ? projectPageUrl(appUrl(), project.shareToken) : null,
    approvals: approvals.map(toRow),
  }
}

function data(input: ApprovalInput) {
  const v = ApprovalInputSchema.parse(input)
  return { ...v, issuedOn: v.issuedOn ? new Date(`${v.issuedOn}T00:00:00Z`) : null }
}

export async function createApproval(domainId: string, projectId: string, input: ApprovalInput): Promise<ApprovalRow> {
  const values = data(input)
  return client.$transaction(async (tx) => {
    // Lock the project row so two quick adds can't both pass the limit.
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "RealEstateProject" WHERE id = ${projectId}::uuid AND "domainId" = ${domainId}::uuid FOR UPDATE`
    if (!locked.length) throw new HttpError(404, 'NOT_FOUND')
    const agg = await tx.projectApproval.aggregate({ where: { projectId }, _count: { _all: true }, _max: { position: true } })
    if (agg._count._all >= MAX_APPROVALS) throw new HttpError(400, 'TOO_MANY_APPROVALS')
    const row = await tx.projectApproval.create({
      data: { domainId, projectId, ...values, position: (agg._max.position ?? -1) + 1 },
      select: SELECT,
    })
    return toRow(row)
  })
}

export async function updateApproval(domainId: string, approvalId: string, input: ApprovalInput): Promise<ApprovalRow> {
  const values = data(input)
  const { count } = await client.projectApproval.updateMany({ where: { id: approvalId, domainId }, data: values })
  if (!count) throw new HttpError(404, 'NOT_FOUND')
  return toRow(await client.projectApproval.findUniqueOrThrow({ where: { id: approvalId }, select: SELECT }))
}

export async function deleteApproval(domainId: string, approvalId: string): Promise<void> {
  const { count } = await client.projectApproval.deleteMany({ where: { id: approvalId, domainId } })
  if (!count) throw new HttpError(404, 'NOT_FOUND')
}

/** Turns the public page on (a new random link) or off (the old link stops working). */
export async function setProjectPage(domainId: string, projectId: string, enabled: boolean): Promise<string | null> {
  const token = enabled ? crypto.randomBytes(16).toString('base64url') : null
  const { count } = await client.realEstateProject.updateMany({
    where: { id: projectId, domainId, ...(enabled ? { shareToken: null } : {}) },
    data: { shareToken: token },
  })
  if (count) return token ? projectPageUrl(appUrl(), token) : null
  // Already on: keep the link people already have.
  const current = await client.realEstateProject.findFirst({ where: { id: projectId, domainId }, select: { shareToken: true } })
  if (!current) throw new HttpError(404, 'NOT_FOUND')
  return current.shareToken ? projectPageUrl(appUrl(), current.shareToken) : null
}

export type PublicProject = {
  company: { name: string; icon: string | null; whatsapp: string | null }
  project: {
    name: string
    type: string
    city: string | null
    location: string | null
    description: string | null
    priceFrom: string | null
    currency: string | null
  }
  approvals: ApprovalRow[]
  units: { available: number; availableFrom: number | null; kinds: { kind: string; count: number }[] } | null
}

/** The public page's data: only a live, public project behind a valid link. */
export async function getPublicProject(token: string, now = new Date()): Promise<PublicProject | null> {
  if (!isProjectToken(token)) return null
  const p = await client.realEstateProject.findUnique({
    where: { shareToken: token },
    select: {
      id: true,
      domainId: true,
      name: true,
      type: true,
      city: true,
      location: true,
      description: true,
      priceFrom: true,
      currency: true,
      status: true,
      isPublic: true,
      domain: {
        select: {
          name: true,
          icon: true,
          whatsAppConfigs: { where: { isActive: true }, select: { displayPhoneNumber: true }, take: 1, orderBy: { createdAt: 'asc' } },
        },
      },
    },
  })
  if (!p || p.status !== 'ACTIVE' || !p.isPublic) return null
  const [approvals, listed, free] = await Promise.all([
    client.projectApproval.findMany({ where: { projectId: p.id, domainId: p.domainId }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], select: SELECT }),
    client.propertyUnit.count({ where: { projectId: p.id, domainId: p.domainId } }),
    client.propertyUnit.groupBy({
      by: ['kind'],
      where: { projectId: p.id, domainId: p.domainId, ...availableWhere(now) },
      _count: { _all: true },
      _min: { price: true },
    }),
  ])
  const prices = free.map((f) => f._min.price).filter((v): v is bigint => v != null).map(Number)
  const { domain, id: _id, domainId: _d, status: _s, isPublic: _p, ...project } = p
  return {
    company: { name: domain.name, icon: domain.icon, whatsapp: domain.whatsAppConfigs[0]?.displayPhoneNumber ?? null },
    project,
    approvals: approvals.map(toRow),
    units: listed
      ? {
          available: free.reduce((n, f) => n + f._count._all, 0),
          availableFrom: prices.length ? Math.min(...prices) : null,
          kinds: free.map((f) => ({ kind: f.kind, count: f._count._all })).sort((a, b) => b.count - a.count),
        }
      : null,
  }
}

/** Approvals per project for the AI, with the public page link where there is one. */
export async function approvalsByProject(domainId: string, projectIds: string[]) {
  if (!projectIds.length) return new Map<string, { title: string; authority: string; reference: string | null }[]>()
  const rows = await client.projectApproval.findMany({
    where: { domainId, projectId: { in: projectIds } },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: { projectId: true, title: true, authority: true, reference: true },
  })
  const map = new Map<string, { title: string; authority: string; reference: string | null }[]>()
  for (const { projectId, ...a } of rows) map.set(projectId, [...(map.get(projectId) ?? []), a])
  return map
}

export { projectPageUrl }
export const publicPageUrl = (token: string | null) => (token ? projectPageUrl(appUrl(), token) : null)
