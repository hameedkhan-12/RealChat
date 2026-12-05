import 'server-only'
import { client } from '@/lib/prisma'

export type KnowledgeCandidate = {
  id: string
  title: string
  content: string
  score: number
  projectId?: string | null
}

export type RetrievalResult = {
  candidates: KnowledgeCandidate[]
  sufficientContext: boolean
}

export type RetrievalInput = {
  domainId: string
  question: string
  /** When set, the selected project's approved knowledge is preferred, other
   *  projects are excluded, and general company knowledge stays available. */
  projectId?: string | null
}

/** Maximum number of knowledge items to retrieve per query.
 *  We fetch ALL active items for the domain then rank by relevance,
  * so older relevant items are not excluded by an arbitrary cap.
 */
const MAX_RETRIEVED = 200

/** Maximum total characters of knowledge context to pass to the model. */
const MAX_CONTEXT_CHARS = 4000

/** Minimum relevance score for a knowledge item to be considered relevant. */
const MIN_RELEVANCE_SCORE = 1

/**
 * Tokenize a question into meaningful words.
 *
 * Uses Unicode letters/numbers rather than `[a-z0-9]` so Urdu (and any other
 * non-Latin script) is not silently discarded. That matters for project
 * matching: a question written in Urdu must still be able to match approved
 * Urdu knowledge, and a non-matching Urdu question must not degrade into
 * "return everything".
 */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((w) => {
      if (w.length === 0) return false
      // Non-Latin scripts (e.g. Urdu) have meaningful words shorter than the
      // three-character cutoff used for Latin filler words like "the"/"is".
      // Keep them instead of silently dropping the visitor's language.
      if (/[^\p{Script=Latin}\p{N}]/u.test(w)) return true
      return w.length > 2
    })
}

/** Score a knowledge item against a question using keyword matching. */
function scoreItem(questionWords: string[], item: { title: string; content: string }): number {
  const text = `${item.title} ${item.content}`.toLowerCase()
  return questionWords.filter((w) => text.includes(w)).length
}

export type RankOptions = {
  /** Project-specific knowledge is preferred over general company knowledge. */
  preferredProjectId?: string | null
}

/** Extra score for an item explicitly approved for the selected project. */
const PROJECT_SCOPE_BOOST = 2

/** Rank knowledge items by keyword relevance to the question. */
export function rankKnowledgeByRelevance(
  question: string,
  items: Array<{ id: string; title: string; content: string; projectId?: string | null }>,
  options: RankOptions = {}
): KnowledgeCandidate[] {
  const qWords = tokenize(question)
  const preferredProjectId = options.preferredProjectId ?? null

  const scopeBoost = (item: { projectId?: string | null }) =>
    preferredProjectId && item.projectId === preferredProjectId ? PROJECT_SCOPE_BOOST : 0

  if (qWords.length === 0) {
    // No meaningful question words - return all items unranked, but still put
    // the selected project's approved knowledge first.
    return items
      .map((item) => ({ ...item, score: scopeBoost(item) }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          (a.projectId ?? '').localeCompare(b.projectId ?? '') ||
          a.title.localeCompare(b.title)
      )
  }

  return items
    .map((item) => ({
      item,
      keywordScore: scoreItem(qWords, item),
    }))
    // A project-scoped item must still be relevant to the question; the scope
    // boost only ranks it above general knowledge with the same match count.
    .filter((x) => x.keywordScore >= MIN_RELEVANCE_SCORE)
    .map((x) => ({ item: x.item, score: x.keywordScore + scopeBoost(x.item) }))
    .sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title))
    .map((x) => ({ ...x.item, score: x.score }))
}

/**
 * Retrieve active knowledge items for a domain, ranked by relevance to the question.
 * All queries are scoped to the tenant's domainId to prevent cross-tenant data leakage.
 * Only active (isActive=true) items are returned.
 *
 * Retrieves ALL active items (bounded by MAX_RETRIEVED) then ranks by relevance,
 * so older relevant items are not excluded by an arbitrary "newest 5" cap.
 */
export async function retrieveKnowledge(input: RetrievalInput): Promise<RetrievalResult> {
  // Only an active, public project in the SAME domain may widen retrieval to
  // its approved knowledge. Archived/unpublished/cross-tenant ids are treated
  // as "no project", so their knowledge can never leak into the answer.
  const project = input.projectId
    ? await client.realEstateProject.findFirst({
        where: {
          id: input.projectId,
          domainId: input.domainId,
          status: 'ACTIVE',
          isPublic: true,
        },
        select: { id: true },
      })
    : null

  const items = await client.knowledgeItem.findMany({
    where: {
      domainId: input.domainId,
      isActive: true,
      // With a selected project: that project's approved items + general
      // company items. Without one: general company items only. Other
      // projects' knowledge is never included.
      ...(project
        ? { OR: [{ projectId: project.id }, { projectId: null }] }
        : { projectId: null }),
    },
    select: { id: true, title: true, content: true, updatedAt: true, projectId: true },
    take: MAX_RETRIEVED,
    orderBy: { updatedAt: 'desc' },
  })

  const ranked = rankKnowledgeByRelevance(input.question, items, {
    preferredProjectId: project?.id ?? null,
  })

  // sufficientContext is true only when we have at least one relevant candidate.
  // If no items match the question, we abstain instead of calling the LLM.
  const sufficientContext = ranked.length > 0

  return {
    candidates: ranked,
    sufficientContext,
  }
}
