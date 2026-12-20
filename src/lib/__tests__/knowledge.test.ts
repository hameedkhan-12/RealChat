import { describe, it, expect } from 'vitest'
import { EMPTY_KNOWLEDGE_FILTER, filterKnowledge, groupKnowledge, knowledgeCategories, type KnowledgeRow } from '@/lib/knowledge'

const row = (id: string, patch: Partial<KnowledgeRow> = {}): KnowledgeRow => ({
  id,
  title: id,
  content: '',
  category: null,
  projectId: null,
  isActive: true,
  updatedAt: '2026-12-20T00:00:00.000Z',
  ...patch,
})

const rows = [
  row('payment', { title: 'What payment plans do you offer?', content: '25% down, 12 quarterly instalments', category: 'Payment', projectId: 'p1' }),
  row('office', { title: 'Where is your office?', content: 'DHA Phase 6, Lahore', category: 'Company' }),
  row('finance', { title: 'Home finance?', content: 'Meezan Bank and HBL', category: 'payment' }),
  row('legal', { title: 'Is it LDA approved?', content: 'Approval in process', category: 'Legal', projectId: 'p2', isActive: false }),
]

describe('knowledge page helpers', () => {
  it('searches every word across question, answer and category', () => {
    const ids = (f: Partial<typeof EMPTY_KNOWLEDGE_FILTER>) => filterKnowledge(rows, { ...EMPTY_KNOWLEDGE_FILTER, ...f }).map((r) => r.id)
    expect(ids({ q: 'lahore office' })).toEqual(['office'])
    expect(ids({ q: 'PAYMENT' })).toEqual(['payment', 'finance'])
    expect(ids({ projectId: 'general' })).toEqual(['office', 'finance'])
    expect(ids({ projectId: 'p2' })).toEqual(['legal'])
    expect(ids({ category: 'Payment' })).toEqual(['payment', 'finance'])
    expect(ids({ status: 'off' })).toEqual(['legal'])
    expect(ids({ status: 'on', projectId: 'p2' })).toEqual([])
  })

  it('lists categories once, most used first', () => {
    expect(knowledgeCategories(rows)).toEqual(['Payment', 'Company', 'Legal'])
  })

  it('groups general answers first, then projects by name', () => {
    const groups = groupKnowledge(rows, [
      { id: 'p1', name: 'Skyline Heights' },
      { id: 'p2', name: 'Emerald Gardens' },
    ])
    expect(groups.map((g) => [g.title, g.rows.map((r) => r.id)])).toEqual([
      ['General company', ['office', 'finance']],
      ['Emerald Gardens', ['legal']],
      ['Skyline Heights', ['payment']],
    ])
  })
})
