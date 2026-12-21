'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import type { LeadStatus } from '@prisma/client'
import { Globe, Loader2, MessageCircle, Search } from 'lucide-react'
import { useDashboardPusher } from '@/hooks/dashboard/use-dashboard-pusher'
import {
  INBOX_FILTERS,
  compareRows,
  inboxKey,
  rowMatches,
  type InboxPageData,
  type InboxRow,
  type InboxStatus,
} from '@/lib/inbox'
import { LEAD_STAGE_LABELS } from '@/lib/lead-stages'
import { cn } from '@/lib/utils'

const STATUS: Record<string, { label: string; dot: string }> = {
  WAITING_AGENT: { label: 'Waiting', dot: 'bg-amber-500' },
  LIVE: { label: 'Live', dot: 'bg-emerald-500' },
  BOT: { label: 'AI assistant', dot: 'bg-primary' },
  CLOSED: { label: 'Closed', dot: 'bg-muted-foreground/40' },
}

const STAGE_TONE: Record<string, string> = {
  CONVERTED: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300',
  LOST: 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300',
  NEGOTIATION: 'bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300',
}

const PAGE = 20
const SEARCH_DEBOUNCE_MS = 250
const REALTIME_DEBOUNCE_MS = 300

/** A loaded filter. `stale` entries are shown at once and refetched behind. */
type Entry = InboxPageData & { stale: boolean }
type Cache = ReadonlyMap<string, Entry>

function relative(iso: string, now: number): string {
  const date = new Date(iso)
  const mins = Math.round((now - date.getTime()) / 60_000)
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins}m`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  return days < 7 ? `${days}d` : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

function initials(name: string): string {
  return name.split(/[\s@]+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?'
}

function ChannelMark({ channel }: { channel?: 'WIDGET' | 'WHATSAPP' }) {
  const whatsapp = channel === 'WHATSAPP'
  const Icon = whatsapp ? MessageCircle : Globe
  return (
    <span
      className={cn(
        'absolute -bottom-0.5 -right-0.5 flex size-[18px] items-center justify-center rounded-full ring-2 ring-card',
        whatsapp ? 'bg-emerald-600 text-white' : 'bg-sky-600 text-white'
      )}
      title={whatsapp ? 'WhatsApp' : 'Website chat'}
    >
      <Icon className="size-2.5" strokeWidth={3} aria-hidden />
      <span className="sr-only">{whatsapp ? 'WhatsApp' : 'Website chat'}</span>
    </span>
  )
}

function Row({ room, now, active, readAt }: { room: InboxRow; now: number; active: boolean; readAt?: string }) {
  const name = room.customer.name || room.customer.email || room.customer.phone || 'Anonymous visitor'
  const status = STATUS[room.status] ?? STATUS.CLOSED!
  const at = room.lastActivityAt ?? room.createdAt
  // Opened here since the list was loaded, and nothing new since: read.
  const unread = active || (readAt !== undefined && at <= readAt) ? 0 : (room.unread ?? 0)
  const stage = room.leadStatus ? LEAD_STAGE_LABELS[room.leadStatus as LeadStatus] : null
  return (
    <li>
      <Link
        href={`/conversations/${room.id}`}
        data-inbox-row
        data-active={active || undefined}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'relative flex items-start gap-3 px-4 py-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          active ? 'bg-primary/[0.07] before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-primary' : 'hover:bg-muted/60'
        )}
      >
        <span className="relative flex size-10 shrink-0">
          <span className="flex size-10 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground ring-1 ring-inset ring-border">{initials(name)}</span>
          <ChannelMark channel={room.channel} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className={cn('truncate text-sm', unread ? 'font-semibold text-foreground' : 'font-medium')}>{name}</span>
            <time dateTime={at} className={cn('shrink-0 text-xs tabular-nums', unread ? 'font-medium text-primary' : 'text-muted-foreground')} suppressHydrationWarning>
              {relative(at, now)}
            </time>
          </span>
          <span className="mt-0.5 flex items-center gap-2">
            <span className={cn('min-w-0 flex-1 truncate text-sm', unread ? 'text-foreground' : 'text-muted-foreground')}>{room.latestMessage || 'No messages yet'}</span>
            {unread > 0 && (
              <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold tabular-nums text-primary-foreground">
                {unread > 99 ? '99+' : unread}
                <span className="sr-only"> unread</span>
              </span>
            )}
          </span>
          <span className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="inline-flex shrink-0 items-center gap-1 font-medium">
              <span className={cn('size-1.5 rounded-full', status.dot)} aria-hidden />
              {status.label}
            </span>
            {stage && (
              <span className={cn('shrink-0 rounded px-1.5 py-px font-medium', STAGE_TONE[room.leadStatus!] ?? 'bg-muted text-muted-foreground')}>{stage}</span>
            )}
            {room.project && <span className="truncate">· {room.project.name}</span>}
            {room.assigneeName && room.status === 'LIVE' && <span className="ml-auto shrink-0 truncate">{room.assigneeName.split(' ')[0]}</span>}
          </span>
        </span>
      </Link>
    </li>
  )
}

function SkeletonRows() {
  return (
    <ul className="divide-y" aria-hidden>
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="flex items-start gap-3 px-4 py-3.5">
          <span className="size-10 shrink-0 animate-pulse rounded-full bg-muted" />
          <span className="flex-1 space-y-2 py-0.5">
            <span className="block h-3.5 w-1/3 animate-pulse rounded bg-muted" />
            <span className="block h-3 w-2/3 animate-pulse rounded bg-muted" />
          </span>
        </li>
      ))}
    </ul>
  )
}

async function fetchPage(
  domainId: string,
  status: InboxStatus | undefined,
  search: string,
  opts: { cursor?: string; limit?: number; signal?: AbortSignal }
): Promise<InboxPageData> {
  const sp = new URLSearchParams({ domainId })
  if (status) sp.set('status', status)
  if (search.trim()) sp.set('search', search.trim())
  if (opts.cursor) sp.set('cursor', opts.cursor)
  if (opts.limit) sp.set('limit', String(opts.limit))
  const res = await fetch(`/api/dashboard/conversations?${sp}`, { signal: opts.signal, cache: 'no-store' })
  const body = (await res.json().catch(() => null)) as { ok: boolean; data?: InboxPageData } | null
  if (!res.ok || !body?.ok || !body.data) throw new Error(`inbox ${res.status}`)
  return body.data
}

/**
 * The conversation list. Filters and search switch on the client: a filter
 * already loaded shows at once, one not yet loaded shows the matching rows we
 * already have while the rest arrives. Realtime events patch rows in place and
 * refetch only this list, never the whole page.
 */
export function InboxList({
  domainId,
  initial,
  initialStatus,
  initialSearch,
  activeId = null,
}: {
  domainId: string
  initial: InboxPageData
  initialStatus?: InboxStatus
  initialSearch: string
  /** The open conversation, highlighted and kept read. */
  activeId?: string | null
}) {
  const [status, setStatus] = useState<InboxStatus | undefined>(initialStatus)
  const [input, setInput] = useState(initialSearch)
  const [search, setSearch] = useState(initialSearch)
  const [cache, setCache] = useState<Cache>(() => new Map([[inboxKey(initialStatus, initialSearch), { ...initial, stale: false }]]))
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set())
  const [failed, setFailed] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const cacheRef = useRef(cache)
  const inflight = useRef(new Map<string, AbortController>())
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const realtimeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const viewRef = useRef({ status, search })
  const connectedOnce = useRef(false)

  useEffect(() => {
    cacheRef.current = cache
  }, [cache])
  useEffect(() => {
    viewRef.current = { status, search }
  }, [status, search])

  /** (Re)load the first page of a filter. Concurrent loads of one filter collapse into the last. */
  const load = useCallback(
    async (s: InboxStatus | undefined, q: string) => {
      const key = inboxKey(s, q)
      inflight.current.get(key)?.abort()
      const ac = new AbortController()
      inflight.current.set(key, ac)
      setLoading((prev) => new Set(prev).add(key))
      // Keep as many rows as the user already paged through.
      const have = cacheRef.current.get(key)?.items.length ?? 0
      try {
        const page = await fetchPage(domainId, s, q, { limit: Math.min(Math.max(have, PAGE), 50), signal: ac.signal })
        setCache((prev) => new Map(prev).set(key, { ...page, stale: false }))
        setFailed(null)
      } catch (e) {
        if (ac.signal.aborted) return
        setFailed(key)
        console.warn('[inbox] load failed', e)
      } finally {
        if (inflight.current.get(key) === ac) {
          inflight.current.delete(key)
          setLoading((prev) => {
            const next = new Set(prev)
            next.delete(key)
            return next
          })
        }
      }
    },
    [domainId]
  )

  const show = useCallback(
    (s: InboxStatus | undefined, q: string) => {
      const entry = cacheRef.current.get(inboxKey(s, q))
      if (!entry || entry.stale) void load(s, q)
      // Keep the address shareable without a navigation (which would re-render the server page).
      const url = new URL(window.location.href)
      if (s) url.searchParams.set('status', s)
      else url.searchParams.delete('status')
      if (q.trim()) url.searchParams.set('search', q.trim())
      else url.searchParams.delete('search')
      url.searchParams.delete('cursor')
      window.history.replaceState(window.history.state, '', url)
    },
    [load]
  )

  const pickStatus = (s: InboxStatus | undefined) => {
    setStatus(s)
    show(s, search)
  }

  const onSearchChange = (value: string) => {
    setInput(value)
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => {
      setSearch(value)
      show(viewRef.current.status, value)
    }, SEARCH_DEBOUNCE_MS)
  }

  const onSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (searchTimer.current) clearTimeout(searchTimer.current)
    setSearch(input)
    show(status, input)
  }

  const loadMore = async () => {
    const key = inboxKey(status, search)
    const entry = cacheRef.current.get(key)
    if (!entry?.nextCursor || loadingMore) return
    setLoadingMore(true)
    try {
      const page = await fetchPage(domainId, status, search, { cursor: entry.nextCursor })
      setCache((prev) => {
        const cur = prev.get(key)
        if (!cur) return prev
        const seen = new Set(cur.items.map((r) => r.id))
        return new Map(prev).set(key, {
          ...cur,
          items: [...cur.items, ...page.items.filter((r) => !seen.has(r.id))],
          nextCursor: page.nextCursor,
        })
      })
    } catch (e) {
      console.warn('[inbox] load more failed', e)
    } finally {
      setLoadingMore(false)
    }
  }

  // Warm the other filters once the first paint is done, so switching is instant.
  useEffect(() => {
    if (initialSearch) return
    const t = setTimeout(() => {
      for (const f of INBOX_FILTERS) {
        if (!cacheRef.current.has(inboxKey(f.value, ''))) void load(f.value, '')
      }
    }, 400)
    return () => clearTimeout(t)
  }, [initialSearch, load])

  // Relative times tick once a minute.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])

  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current)
      if (realtimeTimer.current) clearTimeout(realtimeTimer.current)
      for (const ac of inflight.current.values()) ac.abort()
    },
    []
  )

  /** Everything we hold may be out of date: mark it, then refetch only what is on screen. */
  const refreshSoon = useCallback(() => {
    setCache((prev) => {
      const next = new Map<string, Entry>()
      for (const [k, v] of prev) next.set(k, v.stale ? v : { ...v, stale: true })
      return next
    })
    if (realtimeTimer.current) clearTimeout(realtimeTimer.current)
    realtimeTimer.current = setTimeout(() => {
      realtimeTimer.current = null
      setNow(Date.now())
      void load(viewRef.current.status, viewRef.current.search)
    }, REALTIME_DEBOUNCE_MS)
  }, [load])

  const handlers = useMemo(
    () => ({
      onMessageCreated: refreshSoon,
      onPoll: refreshSoon,
      onRoomUpdated: (e: { roomId: string; status: string; assignedToUserId: string | null }) => {
        // Move the row to its new status right away; the refetch confirms it.
        setCache((prev) => {
          const next = new Map<string, Entry>()
          for (const [k, v] of prev) {
            const [s] = k.split('|')
            const items = v.items
              .map((r) => (r.id === e.roomId ? { ...r, status: e.status, assignedToUserId: e.assignedToUserId } : r))
              .filter((r) => s === 'ALL' || r.status === s)
            next.set(k, { ...v, items })
          }
          return next
        })
        refreshSoon()
      },
      onReconnect: () => {
        // The first connect is not a reconnect: the list was just loaded.
        if (!connectedOnce.current) {
          connectedOnce.current = true
          return
        }
        refreshSoon()
      },
    }),
    [refreshSoon]
  )
  const { connected } = useDashboardPusher(domainId, undefined, handlers)

  const key = inboxKey(status, search)
  const entry = cache.get(key)
  const isLoading = loading.has(key)

  // Not loaded yet: show the matching rows we already hold from other filters.
  const rows = useMemo(() => {
    if (entry) return entry.items
    const byId = new Map<string, InboxRow>()
    for (const v of cache.values()) for (const r of v.items) if (rowMatches(r, status, search)) byId.set(r.id, r)
    return [...byId.values()].sort(compareRows)
  }, [entry, cache, status, search])

  const filtered = Boolean(search.trim() || status)

  // Conversations opened from this list, with the activity time they had then.
  const [readAt, setReadAt] = useState<ReadonlyMap<string, string>>(() => new Map())
  const activeRow = activeId ? rows.find((r) => r.id === activeId) : undefined
  const activeAt = activeRow ? (activeRow.lastActivityAt ?? activeRow.createdAt) : undefined
  if (activeId && activeAt && (readAt.get(activeId) ?? '') < activeAt) {
    setReadAt(new Map(readAt).set(activeId, activeAt))
  }

  const listRef = useRef<HTMLUListElement>(null)

  // j / k anywhere (outside text fields), arrow keys inside the list: open the next or previous conversation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      const inList = Boolean(target && listRef.current?.contains(target))
      const down = e.key === 'j' || (inList && e.key === 'ArrowDown')
      const up = e.key === 'k' || (inList && e.key === 'ArrowUp')
      if (!down && !up) return
      const links = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-inbox-row]') ?? [])]
      if (links.length === 0) return
      const from = inList ? links.indexOf(target!.closest('a') as HTMLAnchorElement) : links.findIndex((a) => a.dataset.active)
      const next = links[from < 0 ? 0 : Math.min(links.length - 1, Math.max(0, from + (down ? 1 : -1)))]
      if (!next) return
      e.preventDefault()
      next.focus()
      if (!next.dataset.active) next.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2.5 border-b p-3">
        <form onSubmit={onSearchSubmit} className="relative" role="search">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            name="search"
            value={input}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search by name, email or phone"
            aria-label="Search conversations"
            className="h-9 w-full rounded-lg border bg-background pl-9 pr-9 text-sm outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
          {isLoading && <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="Loading" />}
        </form>
        <div className="flex items-center gap-2">
          <nav aria-label="Filter by status" className="flex min-w-0 flex-1 flex-wrap gap-1">
            {INBOX_FILTERS.map((f) => {
              const active = f.value === status
              return (
                <button
                  key={f.label}
                  type="button"
                  onClick={() => pickStatus(f.value)}
                  aria-pressed={active}
                  className={cn(
                    'whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                    active ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                >
                  {f.label}
                </button>
              )
            })}
          </nav>
          <span
            className="flex size-5 shrink-0 items-center justify-center"
            title={connected ? 'Live: new messages appear by themselves' : 'Reconnecting: new messages may be late'}
          >
            <span className={cn('size-2 rounded-full', connected ? 'bg-emerald-500' : 'animate-pulse bg-amber-500')} aria-hidden />
            <span className="sr-only">{connected ? 'Live' : 'Reconnecting…'}</span>
          </span>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-y-auto" aria-busy={isLoading}>
        <div className={cn('sticky inset-x-0 top-0 z-10 h-0.5 overflow-hidden transition-opacity', isLoading ? 'opacity-100' : 'opacity-0')} aria-hidden>
          <div className="h-full w-1/3 animate-[inbox-progress_1s_ease-in-out_infinite] bg-primary" />
        </div>
        {rows.length === 0 ? (
          isLoading ? (
            <SkeletonRows />
          ) : (
            <div className="px-6 py-16 text-center">
              <p className="text-sm font-medium">
                {failed === key ? 'Could not load conversations' : filtered ? 'No conversations match' : 'No conversations yet'}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {failed === key
                  ? 'Check your connection and pick the filter again.'
                  : filtered
                    ? 'Try another filter or search.'
                    : 'Chats from your website widget and WhatsApp appear here.'}
              </p>
            </div>
          )
        ) : (
          <ul ref={listRef} className="divide-y" aria-label="Conversations">
            {rows.map((room) => (
              <Row key={room.id} room={room} now={now} active={room.id === activeId} readAt={readAt.get(room.id)} />
            ))}
          </ul>
        )}
        {entry?.nextCursor && (
          <div className="border-t p-3 text-center">
            <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="text-sm font-medium text-primary hover:underline disabled:opacity-60">
              {loadingMore ? 'Loading…' : 'Show older conversations'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
