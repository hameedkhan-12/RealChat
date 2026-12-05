import { describe, it, expect, vi, beforeEach } from 'vitest'
import { client } from '@/lib/prisma'
import { rankKnowledgeByRelevance, retrieveKnowledge } from '@/server/knowledge-retrieval'

vi.mock('@/lib/prisma', () => ({
  client: {
    realEstateProject: { findFirst: vi.fn() },
    knowledgeItem: { findMany: vi.fn() },
  },
}))

const DOMAIN_A = 'domain-a'
const PROJECT_A = 'project-a'
const PROJECT_B = 'project-b'

describe('retrieveKnowledge - project scoping', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('prefers the selected project’s knowledge but keeps general company knowledge', async () => {
    ;(client.realEstateProject.findFirst as any).mockResolvedValue({ id: PROJECT_A })
    ;(client.knowledgeItem.findMany as any).mockResolvedValue([
      { id: 'general', title: 'Company', content: 'Apartments overview', projectId: null },
      { id: 'project', title: 'Al Sana', content: 'Apartments details', projectId: PROJECT_A },
    ])

    const result = await retrieveKnowledge({
      domainId: DOMAIN_A,
      question: 'apartments',
      projectId: PROJECT_A,
    })

    // Scope is enforced in the query: project A or general, never project B.
    expect(client.knowledgeItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          domainId: DOMAIN_A,
          isActive: true,
          OR: [{ projectId: PROJECT_A }, { projectId: null }],
        }),
      })
    )
    expect(result.candidates.map((c) => c.id)).toEqual(['project', 'general'])
  })

  it('rejects a selected project that is not active/public/current-domain', async () => {
    ;(client.realEstateProject.findFirst as any).mockResolvedValue(null)
    ;(client.knowledgeItem.findMany as any).mockResolvedValue([
      { id: 'general', title: 'Company', content: 'Apartments overview', projectId: null },
    ])

    await retrieveKnowledge({
      domainId: DOMAIN_A,
      question: 'apartments',
      projectId: 'archived-or-foreign',
    })

    expect(client.realEstateProject.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'archived-or-foreign',
          domainId: DOMAIN_A,
          status: 'ACTIVE',
          isPublic: true,
        },
      })
    )
    // No project => general company knowledge only.
    expect(client.knowledgeItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ domainId: DOMAIN_A, projectId: null }),
      })
    )
  })

  it('uses general knowledge only when no project is selected', async () => {
    ;(client.knowledgeItem.findMany as any).mockResolvedValue([])

    await retrieveKnowledge({ domainId: DOMAIN_A, question: 'apartments' })

    expect(client.realEstateProject.findFirst).not.toHaveBeenCalled()
    expect(client.knowledgeItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ domainId: DOMAIN_A, projectId: null }),
      })
    )
  })
})

describe('rankKnowledgeByRelevance - project boost and Unicode', () => {
  it('ranks a selected project item above an equally relevant general item', () => {
    const ranked = rankKnowledgeByRelevance(
      'apartments',
      [
        { id: 'general', title: 'Company', content: 'Apartments overview', projectId: null },
        { id: 'project', title: 'Al Sana', content: 'Apartments details', projectId: PROJECT_A },
      ],
      { preferredProjectId: PROJECT_A }
    )
    expect(ranked[0].id).toBe('project')
  })

  it('does not boost a project item that is not relevant to the question', () => {
    const ranked = rankKnowledgeByRelevance(
      'payment plan',
      [
        { id: 'general', title: 'Company', content: 'Payment plan available', projectId: null },
        { id: 'project', title: 'Al Sana', content: 'Location in Lahore', projectId: PROJECT_A },
      ],
      { preferredProjectId: PROJECT_A }
    )
    expect(ranked.map((r) => r.id)).toEqual(['general'])
  })

  it('matches Urdu text instead of discarding it', () => {
    const ranked = rankKnowledgeByRelevance('قیمت کیا', [
      { id: 'urdu', title: 'قیمت', content: 'قیمت کی مکمل تفصیل' },
      { id: 'other', title: 'مقام', content: 'لاہور شہر' },
    ])
    expect(ranked.map((r) => r.id)).toEqual(['urdu'])
  })

  it('returns nothing for an unrelated Urdu question (does not fall back to everything)', () => {
    const ranked = rankKnowledgeByRelevance('بجٹ کتنا', [
      { id: 'urdu', title: 'مقام', content: 'لاہور میں واقع' },
    ])
    expect(ranked).toHaveLength(0)
  })

  it('matches Roman Urdu project names', () => {
    const ranked = rankKnowledgeByRelevance('qeemat kitni hai', [
      { id: 'roman', title: 'Qeemat', content: 'Qeemat ki tafseel' },
      { id: 'other', title: 'Location', content: 'Located in Lahore' },
    ])
    expect(ranked.map((r) => r.id)).toEqual(['roman'])
  })
})
