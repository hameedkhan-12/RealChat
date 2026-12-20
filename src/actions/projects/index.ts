'use server'

import { unitSummaryByProject } from '@/server/units'
import crypto from 'crypto'
import { client } from '@/lib/prisma'
import { requireDomainAccess } from '@/lib/auth'
import { action } from '@/lib/action'
import { HttpError } from '@/lib/errors'
import { logger } from '@/lib/logger'
import { slugify } from '@/lib/slug'
import { importProjects } from '@/server/imports'
import {
  RealEstateProjectInputSchema,
  RealEstateProjectSlugSchema,
  type RealEstateProjectInput,
} from '@/lib/validation'

export type ActionResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number; issues?: { path: string; message: string }[] }

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002')
}

function normaliseAliases(aliases: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const alias of aliases) {
    const key = alias.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(alias.trim())
  }
  return result
}

function resolvedSlug(input: RealEstateProjectInput): string {
  const provided = input.slug?.trim()
  const candidate = provided || slugify(input.name) || `project-${crypto.randomUUID().slice(0, 8)}`
  return RealEstateProjectSlugSchema.parse(candidate)
}

async function nameExists(domainId: string, name: string, excludeId?: string): Promise<boolean> {
  const existing = await client.realEstateProject.findFirst({
    where: {
      domainId,
      name: { equals: name, mode: 'insensitive' },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  })
  return Boolean(existing)
}

async function slugExists(domainId: string, slug: string, excludeId?: string): Promise<boolean> {
  const existing = await client.realEstateProject.findFirst({
    where: {
      domainId,
      slug,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  })
  return Boolean(existing)
}

/**
 * AGENT and OWNER may view projects in their own domain. The query always
 * includes domainId, so a project id from another tenant cannot be read.
 */
export const onGetRealEstateProjects = async (domainId: string): Promise<ActionResult> => {
  return action(async () => {
    await requireDomainAccess(domainId, 'AGENT')
    const projects = await client.realEstateProject.findMany({
      where: { domainId },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        type: true,
        status: true,
        isPublic: true,
        city: true,
        location: true,
        description: true,
        priceFrom: true,
        currency: true,
        aliases: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { knowledgeItems: true, chatRooms: true, leads: true } },
      },
    })
    const units = await unitSummaryByProject(domainId)
    return {
      projects: projects.map((p) => ({ ...p, units: units.get(p.id) ?? { total: 0, available: 0, availableFrom: null } })),
    }
  })
}

/** OWNER only. */
export const onCreateRealEstateProject = async (
  domainId: string,
  input: RealEstateProjectInput
): Promise<ActionResult> => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const parsed = RealEstateProjectInputSchema.parse(input)
    const slug = resolvedSlug(parsed)

    if (await nameExists(domainId, parsed.name)) {
      throw new HttpError(409, 'PROJECT_NAME_EXISTS')
    }
    if (await slugExists(domainId, slug)) {
      throw new HttpError(409, 'PROJECT_SLUG_EXISTS')
    }

    try {
      const project = await client.realEstateProject.create({
        data: {
          domainId,
          name: parsed.name,
          slug,
          type: parsed.type,
          status: parsed.status,
          isPublic: parsed.isPublic,
          city: parsed.city ?? null,
          location: parsed.location ?? null,
          description: parsed.description ?? null,
          priceFrom: parsed.priceFrom ?? null,
          currency: parsed.currency ?? null,
          aliases: normaliseAliases(parsed.aliases),
        },
      })
      return { project }
    } catch (error) {
      // A concurrent create can beat the pre-check; the unique (domainId, slug)
      // constraint is the authoritative guard.
      if (isUniqueConstraintError(error)) throw new HttpError(409, 'PROJECT_SLUG_EXISTS')
      throw error
    }
  })
}

/** OWNER only. The project must already belong to the authorized domain. */
export const onUpdateRealEstateProject = async (
  domainId: string,
  projectId: string,
  input: RealEstateProjectInput
): Promise<ActionResult> => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const parsed = RealEstateProjectInputSchema.parse(input)
    const slug = resolvedSlug(parsed)

    const existing = await client.realEstateProject.findFirst({
      where: { id: projectId, domainId },
      select: { id: true },
    })
    if (!existing) throw new HttpError(403, 'FORBIDDEN')

    if (await nameExists(domainId, parsed.name, projectId)) {
      throw new HttpError(409, 'PROJECT_NAME_EXISTS')
    }
    if (await slugExists(domainId, slug, projectId)) {
      throw new HttpError(409, 'PROJECT_SLUG_EXISTS')
    }

    try {
      const project = await client.realEstateProject.update({
        where: { id: projectId },
        data: {
          name: parsed.name,
          slug,
          type: parsed.type,
          status: parsed.status,
          isPublic: parsed.isPublic,
          city: parsed.city ?? null,
          location: parsed.location ?? null,
          description: parsed.description ?? null,
          priceFrom: parsed.priceFrom ?? null,
          currency: parsed.currency ?? null,
          aliases: normaliseAliases(parsed.aliases),
        },
      })
      logger.info('real estate project updated', { domainId, projectId })
      return { project }
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new HttpError(409, 'PROJECT_SLUG_EXISTS')
      throw error
    }
  })
}

/** Archive rather than delete: history and existing associations are retained. */
export const onArchiveRealEstateProject = async (
  domainId: string,
  projectId: string
): Promise<ActionResult> => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const existing = await client.realEstateProject.findFirst({
      where: { id: projectId, domainId },
      select: { id: true },
    })
    if (!existing) throw new HttpError(403, 'FORBIDDEN')

    const project = await client.realEstateProject.update({
      where: { id: projectId },
      data: { status: 'ARCHIVED' },
    })
    logger.info('real estate project archived', { domainId, projectId })
    return { project }
  })
}

/** Restores ownership/visibility but leaves the project in DRAFT for review. */
export const onRestoreRealEstateProject = async (
  domainId: string,
  projectId: string
): Promise<ActionResult> => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const existing = await client.realEstateProject.findFirst({
      where: { id: projectId, domainId },
      select: { id: true },
    })
    if (!existing) throw new HttpError(403, 'FORBIDDEN')

    const project = await client.realEstateProject.update({
      where: { id: projectId },
      data: { status: 'DRAFT' },
    })
    return { project }
  })
}

/** OWNER only. Preview (commit false) or apply a projects CSV, all rows or none. */
export const onImportRealEstateProjects = async (domainId: string, csv: string, commit: boolean): Promise<ActionResult> =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    if (typeof csv !== 'string') throw new HttpError(400, 'VALIDATION')
    return importProjects(domainId, csv, commit === true)
  })
