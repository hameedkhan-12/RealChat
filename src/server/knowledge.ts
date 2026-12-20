import 'server-only'

import { client } from '@/lib/prisma'
import type { KnowledgeRow } from '@/lib/knowledge'

export const KNOWLEDGE_ROW = { id: true, title: true, content: true, category: true, projectId: true, isActive: true, updatedAt: true } as const

export function toKnowledgeRow(i: Omit<KnowledgeRow, 'updatedAt'> & { updatedAt: Date }): KnowledgeRow {
  return { ...i, updatedAt: i.updatedAt.toISOString() }
}

/** Every answer for a website, newest change first. Callers must have checked access. */
export async function listKnowledge(domainId: string): Promise<KnowledgeRow[]> {
  const items = await client.knowledgeItem.findMany({ where: { domainId }, orderBy: { updatedAt: 'desc' }, select: KNOWLEDGE_ROW })
  return items.map(toKnowledgeRow)
}
