import 'server-only'
import crypto from 'crypto'
import { z } from 'zod'
import { client } from '@/lib/prisma'
import { csvRecords } from '@/lib/csv'
import { slugify } from '@/lib/slug'
import {
  RealEstateProjectInputSchema,
  RealEstateProjectSlugSchema,
  RealEstateProjectStatusSchema,
  RealEstateProjectTypeSchema,
} from '@/lib/validation'

/**
 * CSV import of projects and knowledge, so a pilot can load its inventory and
 * FAQs in one go. Validate first (preview), then apply all rows in one
 * transaction or none: a half-imported price list is worse than none.
 */

export const MAX_IMPORT_ROWS = 500
export const MAX_IMPORT_BYTES = 1_000_000

export type ImportReport = {
  total: number
  created: number
  updated: number
  errors: { row: number; message: string }[]
  committed: boolean
}

const blank = (v: string | undefined) => (v && v.trim() ? v.trim() : null)

const pick = (r: Record<string, string>, ...keys: string[]) => {
  for (const k of keys) if (blank(r[k])) return r[k].trim()
  return null
}

const bool = (v: string | null, fallback: boolean) =>
  v == null ? fallback : !/^(no|false|0|n|off|hidden|private)$/i.test(v.trim())

const enumValue = <T extends string>(schema: z.ZodEnum<[T, ...T[]]>, v: string | null, fallback: T): T | 'INVALID' => {
  if (!v) return fallback
  const parsed = schema.safeParse(v.trim().toUpperCase().replace(/[\s-]+/g, '_'))
  return parsed.success ? parsed.data : 'INVALID'
}

function readCsv(text: string, required: string[]) {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) return { error: 'The file is over 1 MB.' } as const
  const { headers, records } = csvRecords(text)
  const missing = required.filter((h) => !headers.includes(h))
  if (missing.length) return { error: `Missing column: ${missing.join(', ')}.` } as const
  if (!records.length) return { error: 'The file has no rows.' } as const
  if (records.length > MAX_IMPORT_ROWS) return { error: `At most ${MAX_IMPORT_ROWS} rows per file.` } as const
  return { records } as const
}

const fileError = (message: string): ImportReport => ({
  total: 0,
  created: 0,
  updated: 0,
  errors: [{ row: 0, message }],
  committed: false,
})

const issueText = (e: z.ZodError) => e.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ')

// ── Projects ────────────────────────────────────────────────────────────────

/**
 * Columns: name (required), type, status, city, location, price_from,
 * currency, description, aliases (separated by "|"), slug, public.
 * Rows match existing projects by slug or name (case-insensitive) and update
 * them; others are created. Status defaults to ACTIVE so the agent can use
 * them straight away.
 */
export async function importProjects(domainId: string, csv: string, commit: boolean): Promise<ImportReport> {
  const read = readCsv(csv, ['name'])
  if ('error' in read) return fileError(read.error!)

  const existing = await client.realEstateProject.findMany({
    where: { domainId },
    select: { id: true, name: true, slug: true },
  })
  const byName = new Map(existing.map((p) => [p.name.toLowerCase(), p]))
  const bySlug = new Map(existing.map((p) => [p.slug, p]))

  const errors: ImportReport['errors'] = []
  const seen = new Set<string>()
  const ops: Array<{ id: string | null; data: z.infer<typeof RealEstateProjectInputSchema> & { slug: string } }> = []

  read.records.forEach((r, i) => {
    const row = i + 2 // header is row 1
    const type = enumValue(RealEstateProjectTypeSchema, pick(r, 'type'), 'RESIDENTIAL')
    const status = enumValue(RealEstateProjectStatusSchema, pick(r, 'status'), 'ACTIVE')
    if (type === 'INVALID') return errors.push({ row, message: 'type must be residential, commercial, mixed use or land' })
    if (status === 'INVALID') return errors.push({ row, message: 'status must be draft, active or archived' })

    const parsed = RealEstateProjectInputSchema.safeParse({
      name: pick(r, 'name') ?? '',
      slug: pick(r, 'slug'),
      type,
      status,
      isPublic: bool(pick(r, 'public', 'is_public'), true),
      city: pick(r, 'city'),
      location: pick(r, 'location', 'area'),
      description: pick(r, 'description'),
      priceFrom: pick(r, 'price_from', 'price', 'starting_price'),
      currency: pick(r, 'currency'),
      aliases: (pick(r, 'aliases') ?? '').split(/[|;]/).map((a) => a.trim()).filter(Boolean),
    })
    if (!parsed.success) return errors.push({ row, message: issueText(parsed.error) })

    const data = parsed.data
    const match = (data.slug && bySlug.get(data.slug)) || byName.get(data.name.toLowerCase())
    const slug = RealEstateProjectSlugSchema.safeParse(
      data.slug || match?.slug || slugify(data.name) || `project-${crypto.randomUUID().slice(0, 8)}`
    )
    if (!slug.success) return errors.push({ row, message: 'slug may use only a-z, 0-9 and dashes' })

    const key = match?.id ?? `new:${slug.data}`
    if (seen.has(key) || seen.has(`name:${data.name.toLowerCase()}`)) {
      return errors.push({ row, message: `"${data.name}" appears more than once in the file` })
    }
    // A new project may not take a slug that another project already uses.
    const owner = bySlug.get(slug.data)
    if (owner && owner.id !== match?.id) return errors.push({ row, message: `slug "${slug.data}" belongs to ${owner.name}` })
    seen.add(key)
    seen.add(`name:${data.name.toLowerCase()}`)
    ops.push({ id: match?.id ?? null, data: { ...data, slug: slug.data } })
  })

  const report: ImportReport = {
    total: read.records.length,
    created: ops.filter((o) => !o.id).length,
    updated: ops.filter((o) => o.id).length,
    errors,
    committed: false,
  }
  if (!commit || errors.length) return report

  await client.$transaction(
    async (tx) => {
      for (const { id, data } of ops) {
        const values = {
          name: data.name,
          slug: data.slug,
          type: data.type,
          status: data.status,
          isPublic: data.isPublic,
          city: data.city ?? null,
          location: data.location ?? null,
          description: data.description ?? null,
          priceFrom: data.priceFrom ?? null,
          currency: data.currency ?? null,
          aliases: [...new Map(data.aliases.map((a) => [a.toLowerCase(), a])).values()],
        }
        if (id) await tx.realEstateProject.update({ where: { id }, data: values })
        else await tx.realEstateProject.create({ data: { domainId, ...values } })
      }
    },
    { timeout: 30_000 }
  )
  return { ...report, committed: true }
}

// ── Knowledge ───────────────────────────────────────────────────────────────

const KnowledgeRow = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(10000),
  category: z.string().trim().max(100).nullable(),
  isActive: z.boolean(),
})

/**
 * Columns: title and content (required; "question"/"answer" also work),
 * category, project (name or slug; empty = general company knowledge), active.
 * A row with the same title and project as an existing item updates it.
 */
export async function importKnowledge(domainId: string, csv: string, commit: boolean): Promise<ImportReport> {
  const { headers } = csvRecords(csv.slice(0, 2000))
  const faqStyle = headers.includes('question') && headers.includes('answer')
  const read = readCsv(csv, faqStyle ? ['question', 'answer'] : ['title', 'content'])
  if ('error' in read) return fileError(read.error!)

  const [projects, items] = await Promise.all([
    client.realEstateProject.findMany({ where: { domainId }, select: { id: true, name: true, slug: true, aliases: true } }),
    client.knowledgeItem.findMany({ where: { domainId }, select: { id: true, title: true, projectId: true } }),
  ])
  const projectByKey = new Map<string, string>()
  for (const p of projects) {
    for (const k of [p.name, p.slug, ...p.aliases]) projectByKey.set(k.trim().toLowerCase(), p.id)
  }
  const itemKey = (title: string, projectId: string | null) => `${projectId ?? '-'}:${title.toLowerCase()}`
  const itemByKey = new Map(items.map((it) => [itemKey(it.title, it.projectId), it.id]))

  const errors: ImportReport['errors'] = []
  const seen = new Set<string>()
  const ops: Array<{ id: string | null; projectId: string | null; data: z.infer<typeof KnowledgeRow> }> = []

  read.records.forEach((r, i) => {
    const row = i + 2
    const projectName = pick(r, 'project')
    const projectId = projectName ? (projectByKey.get(projectName.toLowerCase()) ?? null) : null
    if (projectName && !projectId) return errors.push({ row, message: `no project named "${projectName}"` })

    const parsed = KnowledgeRow.safeParse({
      title: pick(r, faqStyle ? 'question' : 'title') ?? '',
      content: pick(r, faqStyle ? 'answer' : 'content') ?? '',
      category: pick(r, 'category'),
      isActive: bool(pick(r, 'active', 'is_active'), true),
    })
    if (!parsed.success) return errors.push({ row, message: issueText(parsed.error) })

    const key = itemKey(parsed.data.title, projectId)
    if (seen.has(key)) return errors.push({ row, message: `"${parsed.data.title}" appears more than once for this project` })
    seen.add(key)
    ops.push({ id: itemByKey.get(key) ?? null, projectId, data: parsed.data })
  })

  const report: ImportReport = {
    total: read.records.length,
    created: ops.filter((o) => !o.id).length,
    updated: ops.filter((o) => o.id).length,
    errors,
    committed: false,
  }
  if (!commit || errors.length) return report

  await client.$transaction(
    async (tx) => {
      for (const { id, projectId, data } of ops) {
        if (id) await tx.knowledgeItem.update({ where: { id }, data: { ...data, projectId } })
        else await tx.knowledgeItem.create({ data: { domainId, projectId, ...data } })
      }
    },
    { timeout: 30_000 }
  )
  return { ...report, committed: true }
}
