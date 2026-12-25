/** Project approvals and the public project page: shared rules. Client-safe. */
import { z } from 'zod'

/** Common documents, offered as suggestions; any title is allowed. */
export const APPROVAL_TITLES = [
  'NOC',
  'Layout plan approval',
  'Building plan approval',
  'Title and ownership documents',
  'Environmental approval (EPA)',
  'Society registration',
] as const

/** Common issuing authorities in Pakistan, offered as suggestions. */
export const APPROVAL_AUTHORITIES = ['LDA', 'RDA', 'CDA', 'KDA', 'SBCA', 'FDA', 'PHATA', 'DHA', 'EPA', 'Punjab Board of Revenue'] as const

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .url('Enter a full link starting with https://')
  .refine((v) => /^https:\/\//i.test(v), 'Enter a full link starting with https://')

const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.union([z.literal('').transform(() => null), z.null(), schema]).optional().transform((v) => v ?? null)

export const ApprovalInputSchema = z.object({
  title: z.string().trim().min(2, 'Name the document').max(80),
  authority: z.string().trim().min(2, 'Who issued it?').max(60),
  reference: optional(z.string().trim().max(80)),
  issuedOn: optional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2025-03-31')),
  documentUrl: optional(httpsUrl),
  verifyUrl: optional(httpsUrl),
})
export type ApprovalInput = z.input<typeof ApprovalInputSchema>

export type ApprovalRow = {
  id: string
  title: string
  authority: string
  reference: string | null
  /** YYYY-MM-DD */
  issuedOn: string | null
  documentUrl: string | null
  verifyUrl: string | null
}

export const MAX_APPROVALS = 20

const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/
export const isProjectToken = (value: string) => TOKEN_RE.test(value)

export function projectPageUrl(appUrl: string, token: string): string {
  return `${appUrl.replace(/\/+$/, '')}/p/${token}`
}

/** "31 March 2025" for a YYYY-MM-DD date, without shifting the day. */
export function issuedLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  if (!y || !m || !d) return ymd
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)))
}
