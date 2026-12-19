/** Shared between the inbox server page, its API route and the client list. */

export type InboxStatus = 'BOT' | 'WAITING_AGENT' | 'LIVE' | 'CLOSED'

/** A conversation row as it crosses the network: dates are ISO strings. */
export type InboxRow = {
  id: string
  status: string
  createdAt: string
  lastActivityAt: string | null
  customer: { id: string; email: string | null; name: string | null; phone: string | null }
  assignedToUserId: string | null
  latestMessage: string | null
  project: { id: string; name: string } | null
  qualificationStatus: string | null
  /** Where the buyer is talking to us. Optional so older payloads still parse. */
  channel?: 'WIDGET' | 'WHATSAPP'
  /** Buyer messages no one has opened yet. */
  unread?: number
  /** Pipeline stage of the lead made from this conversation, if any. */
  leadStatus?: string | null
  /** Name of the agent who owns the conversation. */
  assigneeName?: string | null
}

export type InboxPageData = { items: InboxRow[]; nextCursor: string | null }

export const INBOX_FILTERS: { value?: InboxStatus; label: string }[] = [
  { label: 'All' },
  { value: 'WAITING_AGENT', label: 'Waiting' },
  { value: 'LIVE', label: 'Live' },
  { value: 'BOT', label: 'Assistant' },
  { value: 'CLOSED', label: 'Closed' },
]

export const INBOX_STATUSES: readonly InboxStatus[] = ['BOT', 'WAITING_AGENT', 'LIVE', 'CLOSED']

export function parseInboxStatus(value: unknown): InboxStatus | undefined {
  return INBOX_STATUSES.includes(value as InboxStatus) ? (value as InboxStatus) : undefined
}

export function inboxKey(status: InboxStatus | undefined, search: string): string {
  return `${status ?? 'ALL'}|${search.trim().toLowerCase()}`
}

/** Does a row belong in this filter? Mirrors the server's search (name, email, phone). */
export function rowMatches(row: InboxRow, status: InboxStatus | undefined, search: string): boolean {
  if (status && row.status !== status) return false
  const q = search.trim().toLowerCase()
  if (!q) return true
  const { name, email, phone } = row.customer
  return [name, email, phone].some((v) => v?.toLowerCase().includes(q))
}

/** Newest activity first, then id, the same order as the server. */
export function compareRows(a: InboxRow, b: InboxRow): number {
  const at = (r: InboxRow) => r.lastActivityAt ?? r.createdAt
  const diff = at(b).localeCompare(at(a))
  return diff !== 0 ? diff : a.id.localeCompare(b.id)
}
