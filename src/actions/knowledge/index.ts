'use server'

import { client } from '@/lib/prisma'
import { requireDomainAccess } from '@/lib/auth'
import { action } from '@/lib/action'
import { HttpError } from '@/lib/errors'
import { z } from 'zod'
import { importKnowledge } from '@/server/imports'
import { KNOWLEDGE_ROW, listKnowledge, toKnowledgeRow } from '@/server/knowledge'

/**
 * KnowledgeItem vs HelpDesk relationship (documented per R8 acceptance):
 *
 * KnowledgeItem is the CANONICAL source for AI knowledge retrieval.
 *   - Used by retrieveKnowledge() in src/server/knowledge-retrieval.ts
   *   - Used by generateGroundedAnswer() in src/server/ai-answer.ts
   *   - Managed via onUpsertKnowledgeItem / onDeleteKnowledgeItem below
   *   - Tenant-scoped, isActive flag controls visibility
 *
 * HelpDesk is a SEPARATE FAQ model (src/prisma/schema.prisma HelpDesk).
 *   - NOT used by AI retrieval; serves as a standalone dashboard FAQ.
 *   - No write path to/from KnowledgeItem exists by design.
 *   - Future work: either migrate HelpDesk items into KnowledgeItem or
   *   remove HelpDesk to avoid duplicate stores.
 *
 * Do not read from both stores in AI paths. Use KnowledgeItem exclusively
 * for AI answer generation.
 */

const KnowledgeItemInput = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(10000),
  category: z.string().trim().max(100).optional().nullable(),
  // NULL = general company knowledge. A project id approves the item for that
  // project only; it must belong to the same domain.
  projectId: z.string().uuid().optional().nullable(),
  isActive: z.boolean().default(true),
})

async function assertProjectInDomain(domainId: string, projectId?: string | null) {
  if (!projectId) return null
  const project = await client.realEstateProject.findFirst({
    where: { id: projectId, domainId },
    select: { id: true },
  })
  if (!project) throw new HttpError(403, 'PROJECT_NOT_FOUND')
  return project.id
}

export const onGetKnowledgeItems = async (domainId: string) =>
  action(async () => {
    await requireDomainAccess(domainId)
    return { items: await listKnowledge(domainId) }
  })

export const onUpsertKnowledgeItem = async (
  domainId: string,
  itemId: string | null,
  input: {
    title: string
    content: string
    category?: string | null
    projectId?: string | null
    isActive: boolean
  }
) =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const parsed = KnowledgeItemInput.parse(input)
    const projectId = await assertProjectInDomain(domainId, parsed.projectId)
    const data = { title: parsed.title, content: parsed.content, category: parsed.category || null, projectId, isActive: parsed.isActive }
    if (itemId) {
      const existing = await client.knowledgeItem.findFirst({ where: { id: itemId, domainId }, select: { id: true } })
      if (!existing) throw new HttpError(404, 'NOT_FOUND')
      return { item: toKnowledgeRow(await client.knowledgeItem.update({ where: { id: itemId }, data, select: KNOWLEDGE_ROW })) }
    }
    return { item: toKnowledgeRow(await client.knowledgeItem.create({ data: { ...data, domainId }, select: KNOWLEDGE_ROW })) }
  })

/** OWNER: turn an answer on or off for the AI without touching its text. */
export const onSetKnowledgeActive = async (domainId: string, itemId: string, isActive: boolean) =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const { count } = await client.knowledgeItem.updateMany({ where: { id: itemId, domainId }, data: { isActive: isActive === true } })
    if (count === 0) throw new HttpError(404, 'NOT_FOUND')
    return { id: itemId, isActive: isActive === true }
  })

export const onDeleteKnowledgeItem = async (domainId: string, itemId: string) =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const { count } = await client.knowledgeItem.deleteMany({ where: { id: itemId, domainId } })
    if (count === 0) throw new HttpError(404, 'NOT_FOUND')
    return { id: itemId }
  })

/** OWNER only. Preview (commit false) or apply a knowledge/FAQ CSV, all rows or none. */
export const onImportKnowledgeItems = async (domainId: string, csv: string, commit: boolean) =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    if (typeof csv !== 'string') throw new HttpError(400, 'VALIDATION')
    return importKnowledge(domainId, csv, commit === true)
  })
