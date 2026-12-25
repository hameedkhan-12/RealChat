/** Filters for the leads list, shared by the page, the action and the client. Client-safe. */

import type { LeadStatus } from '@prisma/client'
import { LEAD_STAGES } from '@/lib/lead-stages'

export const LEAD_SORTS = { activity: 'Latest activity', newest: 'Newest first', oldest: 'Oldest first' } as const
export type LeadSort = keyof typeof LEAD_SORTS

export type LeadFilters = {
  q: string
  stage: LeadStatus | null
  /** 'me', 'none' or a user id. */
  agent: string | null
  channel: 'WIDGET' | 'WHATSAPP' | null
  overdue: boolean
  /** Buyers with a foreign phone number (overseas Pakistanis). */
  abroad: boolean
  sort: LeadSort
}

export const LEADS_PAGE = 50
/** Cards loaded per pipeline column; "Show more" pages with LEADS_PAGE. */
export const PIPELINE_PER_STAGE = 25

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Anything unknown in the address falls back to "no filter". */
export function parseLeadFilters(sp: Record<string, string | string[] | undefined>): LeadFilters {
  const one = (k: string) => {
    const v = sp[k]
    return typeof v === 'string' ? v : Array.isArray(v) ? v[0] ?? '' : ''
  }
  const stage = one('stage') as LeadStatus
  const agent = one('agent')
  const channel = one('channel')
  const sort = one('sort') as LeadSort
  return {
    q: one('q').trim().slice(0, 100),
    stage: LEAD_STAGES.includes(stage) ? stage : null,
    agent: agent === 'me' || agent === 'none' || UUID.test(agent) ? agent : null,
    channel: channel === 'WIDGET' || channel === 'WHATSAPP' ? channel : null,
    overdue: one('overdue') === '1',
    abroad: one('abroad') === '1',
    sort: sort in LEAD_SORTS ? sort : 'activity',
  }
}

/** The address for a set of filters; defaults are left out. */
export function leadFiltersQuery(f: LeadFilters): string {
  const sp = new URLSearchParams()
  if (f.q) sp.set('q', f.q)
  if (f.stage) sp.set('stage', f.stage)
  if (f.agent) sp.set('agent', f.agent)
  if (f.channel) sp.set('channel', f.channel)
  if (f.overdue) sp.set('overdue', '1')
  if (f.abroad) sp.set('abroad', '1')
  if (f.sort !== 'activity') sp.set('sort', f.sort)
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export type LeadListRow = {
  id: string
  customerId: string
  name: string
  phone: string | null
  email: string | null
  status: LeadStatus
  channel: 'WIDGET' | 'WHATSAPP'
  roomId: string
  project: string | null
  agent: string | null
  /** Country of a buyer abroad, from their phone number. */
  country: string | null
  nextFollowUp: { title: string; dueAt: string } | null
  lastActivityAt: string
  createdAt: string
}

export type LeadListPage = {
  rows: LeadListRow[]
  hasMore: boolean
  /** Leads per stage for the current search, agent, channel and overdue filters. */
  stageCounts: Partial<Record<LeadStatus, number>>
  total: number
}

/** Short names for the stage tabs and chips. */
export const STAGE_SHORT: Record<LeadStatus, string> = {
  NEW: 'New',
  CONTACTED: 'Contacted',
  QUALIFIED: 'Qualified',
  SITE_VISIT_SCHEDULED: 'Visit booked',
  SITE_VISIT_COMPLETED: 'Visited',
  NEGOTIATION: 'Negotiation',
  CONVERTED: 'Won',
  LOST: 'Lost',
}

export const STAGE_CHIP: Record<LeadStatus, string> = {
  NEW: 'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/20',
  CONTACTED: 'bg-muted text-foreground ring-border',
  QUALIFIED: 'bg-indigo-50 text-indigo-700 ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/20',
  SITE_VISIT_SCHEDULED: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20',
  SITE_VISIT_COMPLETED: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20',
  NEGOTIATION: 'bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/20',
  CONVERTED: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20',
  LOST: 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/20',
}

