/**
 * Pure helpers for the dashboard. No React, DB or server imports so they can be unit tested.
 */

export type ConversationStats = {
  total?: number
  live?: number
  waitingAgent?: number
  closed?: number
  assignedToMe?: number
}

export type BreakdownSegment = {
  key: 'bot' | 'live' | 'waiting' | 'closed'
  label: string
  count: number
  /** Share of all conversations, 0-100 (one decimal). */
  percent: number
}

/**
 * Splits total conversations by status. "Bot" is everything not live, waiting or closed
 * (rooms the assistant is still handling), derived so the four segments always add up.
 */
export function buildBreakdown(stats: ConversationStats | null | undefined): BreakdownSegment[] {
  const total = Math.max(0, stats?.total ?? 0)
  const live = Math.max(0, stats?.live ?? 0)
  const waiting = Math.max(0, stats?.waitingAgent ?? 0)
  const closed = Math.max(0, stats?.closed ?? 0)
  const bot = Math.max(0, total - live - waiting - closed)
  const pct = (n: number) => (total === 0 ? 0 : Math.round((n / total) * 1000) / 10)
  return [
    { key: 'bot', label: 'Handled by assistant', count: bot, percent: pct(bot) },
    { key: 'waiting', label: 'Waiting for agent', count: waiting, percent: pct(waiting) },
    { key: 'live', label: 'Live with agent', count: live, percent: pct(live) },
    { key: 'closed', label: 'Closed', count: closed, percent: pct(closed) },
  ]
}

/** "just now", "5 min ago", "3 hr ago", "2 days ago", then a short date. */
export function timeAgo(iso: string, now: Date = new Date()): string {
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return ''
  const seconds = Math.floor((now.getTime() - then.getTime()) / 1000)
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days} ${days === 1 ? 'day' : 'days'} ago`
  return then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

/** "Mon 14 Dec, 9:00 am" in the tenant's timezone; falls back to UTC for a bad zone. */
export function formatBookingTime(iso: string, timeZone: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone }).format(date)
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date)
  }
}

export function greetingForHour(hour: number): string {
  if (hour < 5) return 'Working late'
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const first = parts[0][0] ?? '?'
  const second = parts.length > 1 ? (parts[parts.length - 1][0] ?? '') : ''
  return (first + second).toUpperCase()
}

/** Pipeline order for the leads snapshot (matches the LeadStatus enum). */
export const LEAD_STAGES = [
  { status: 'NEW', label: 'New' },
  { status: 'CONTACTED', label: 'Contacted' },
  { status: 'QUALIFIED', label: 'Qualified' },
  { status: 'SITE_VISIT_SCHEDULED', label: 'Site visit booked' },
  { status: 'SITE_VISIT_COMPLETED', label: 'Visited' },
  { status: 'NEGOTIATION', label: 'Negotiation' },
  { status: 'CONVERTED', label: 'Converted' },
  { status: 'LOST', label: 'Lost' },
] as const

export type LeadStageRow = { status: string; label: string; count: number; width: number }

/** Rows with a bar width (0-100) relative to the largest stage, so small counts stay visible. */
export function buildLeadStageRows(byStatus: Record<string, number>): { rows: LeadStageRow[]; total: number } {
  const counts = LEAD_STAGES.map((s) => Math.max(0, byStatus[s.status] ?? 0))
  const max = Math.max(0, ...counts)
  const rows = LEAD_STAGES.map((s, i) => ({
    status: s.status as string,
    label: s.label as string,
    count: counts[i],
    width: max === 0 || counts[i] === 0 ? 0 : Math.max(6, Math.round((counts[i] / max) * 100)),
  }))
  return { rows, total: counts.reduce((a, b) => a + b, 0) }
}
