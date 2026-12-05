import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'

type ProjectQueryClient = Pick<Prisma.TransactionClient, 'realEstateProject'>

export type ActiveProjectMatch = {
  id: string
  name: string
  slug: string
}

/**
 * Active + public projects are the only ones the widget may offer. Archived
 * and draft projects are excluded here, not merely hidden in the UI.
 */
export async function getActivePublicProjects(
  domainId: string,
  db: ProjectQueryClient = client
): Promise<ActiveProjectMatch[]> {
  return db.realEstateProject.findMany({
    where: { domainId, status: 'ACTIVE', isPublic: true },
    select: { id: true, name: true, slug: true },
    orderBy: { name: 'asc' },
  })
}

/** Normalise a visitor-supplied project value for comparison. */
function normaliseProjectAnswer(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Resolve a flow answer to an active project in the visitor's domain.
 *
 * Accepts the project's name, slug or any configured alias (which is how Urdu
 * and Roman Urdu names are supported). Everything is compared inside the
 * authorization boundary of `domainId`; an id/name from another tenant never
 * matches. Returns null when the selection is unknown, archived or not public.
 */
export async function findActiveProjectByAnswer(
  domainId: string,
  answer: string,
  db: ProjectQueryClient = client
): Promise<ActiveProjectMatch | null> {
  const needle = normaliseProjectAnswer(answer)
  if (!needle) return null

  const projects = await db.realEstateProject.findMany({
    where: { domainId, status: 'ACTIVE', isPublic: true },
    select: { id: true, name: true, slug: true, aliases: true },
    orderBy: { name: 'asc' },
    take: 200,
  })

  for (const project of projects) {
    const candidates = [project.slug, project.name, ...project.aliases]
    if (candidates.some((candidate) => normaliseProjectAnswer(candidate) === needle)) {
      return { id: project.id, name: project.name, slug: project.slug }
    }
  }

  return null
}
