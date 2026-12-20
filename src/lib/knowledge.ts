/** Knowledge page rows and filters. Client-safe. */

export type KnowledgeRow = {
  id: string
  title: string
  content: string
  category: string | null
  projectId: string | null
  isActive: boolean
  updatedAt: string
}

export type KnowledgeFilter = { q: string; projectId: 'all' | 'general' | string; category: string | null; status: 'all' | 'on' | 'off' }

export const EMPTY_KNOWLEDGE_FILTER: KnowledgeFilter = { q: '', projectId: 'all', category: null, status: 'all' }

/** Words in the question, answer or category, in any order, ignoring case. */
export function filterKnowledge(rows: KnowledgeRow[], f: KnowledgeFilter): KnowledgeRow[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((r) => {
    if (f.status === 'on' && !r.isActive) return false
    if (f.status === 'off' && r.isActive) return false
    if (f.projectId === 'general' && r.projectId) return false
    if (f.projectId !== 'all' && f.projectId !== 'general' && r.projectId !== f.projectId) return false
    if (f.category && (r.category ?? '').toLowerCase() !== f.category.toLowerCase()) return false
    if (words.length === 0) return true
    const text = `${r.title}\n${r.content}\n${r.category ?? ''}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** Categories in use, most used first, spelled as first written. */
export function knowledgeCategories(rows: KnowledgeRow[]): string[] {
  const seen = new Map<string, { name: string; n: number }>()
  for (const r of rows) {
    const c = r.category?.trim()
    if (!c) continue
    const k = c.toLowerCase()
    const e = seen.get(k)
    if (e) e.n++
    else seen.set(k, { name: c, n: 1 })
  }
  return [...seen.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).map((e) => e.name)
}

/** Groups in page order: general company answers first, then projects by name. */
export function groupKnowledge(rows: KnowledgeRow[], projects: { id: string; name: string }[]) {
  const name = new Map(projects.map((p) => [p.id, p.name]))
  const groups = new Map<string, { key: string; title: string; rows: KnowledgeRow[] }>()
  for (const r of rows) {
    const key = r.projectId ?? 'general'
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { key, title: r.projectId ? (name.get(r.projectId) ?? 'Removed project') : 'General company', rows: [] }))
    g.rows.push(r)
  }
  return [...groups.values()].sort((a, b) => (a.key === 'general' ? -1 : b.key === 'general' ? 1 : a.title.localeCompare(b.title)))
}

/** What to tell the owner for an action error code. */
export function knowledgeError(code: string): string {
  if (code === 'PROJECT_NOT_FOUND') return 'That project was deleted. Pick another one.'
  if (code === 'NOT_FOUND') return 'That answer was already deleted. Reload the page.'
  if (code === 'VALIDATION') return 'Write both the question and the answer.'
  if (code === 'FORBIDDEN') return 'Only the website owner can change answers.'
  return 'Could not save. Try again.'
}
