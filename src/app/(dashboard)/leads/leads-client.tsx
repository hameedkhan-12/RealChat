'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'
import type { LeadStatus } from '@prisma/client'
import { CalendarClock, Download, Globe, Loader2, MessageCircle, MoreHorizontal, Plane, Search } from 'lucide-react'
import { onGetLeadsPage } from '@/actions/leads'
import { onDeleteLead, onExportLeadsCSV } from '@/actions/settings'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { dueText, shortDate } from '@/lib/chat-time'
import { LEAD_STAGES } from '@/lib/lead-stages'
import { LEAD_SORTS, STAGE_CHIP, STAGE_SHORT, leadFiltersQuery, type LeadFilters, type LeadListPage, type LeadListRow, type LeadSort } from '@/lib/leads-list'
import { cn } from '@/lib/utils'

function relative(iso: string, now: number, timeZone: string) {
  const mins = Math.round((now - new Date(iso).getTime()) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.round(hours / 24)
  return days < 7 ? `${days} day${days === 1 ? '' : 's'} ago` : shortDate(iso, timeZone)
}

function initials(name: string) {
  return name.split(/[\s@]+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?'
}

type Props = {
  domainId: string
  filters: LeadFilters
  page: LeadListPage
  members: { id: string; name: string }[]
  currentUserId: string
  canDelete: boolean
  timeZone: string
}

const SEARCH_DEBOUNCE_MS = 300

export function LeadsClient({ domainId, filters, page, members, currentUserId, canDelete, timeZone }: Props) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [search, setSearch] = useState(filters.q)
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const query = leadFiltersQuery(filters)
  // Rows from "Show more" and deletions belong to one set of filters; a new set starts clean.
  const [more, setMore] = useState<{ query: string; rows: LeadListRow[]; hasMore: boolean } | null>(null)
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set())
  const [loadingMore, setLoadingMore] = useState(false)
  const [confirm, setConfirm] = useState<LeadListRow | null>(null)
  const [now] = useState(() => Date.now())

  const extra = more?.query === query ? more : null
  const rows = [...page.rows, ...(extra?.rows ?? [])].filter((r) => !removed.has(r.customerId))
  const hasMore = extra ? extra.hasMore : page.hasMore

  const apply = (patch: Partial<LeadFilters>) => {
    const next = { ...filters, ...patch }
    startTransition(() => router.replace(`/leads${leadFiltersQuery(next)}`, { scroll: false }))
  }

  const onSearch = (value: string) => {
    setSearch(value)
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => apply({ q: value.trim() }), SEARCH_DEBOUNCE_MS)
  }

  const loadMore = async () => {
    setLoadingMore(true)
    const res = await onGetLeadsPage(domainId, query.replace(/^\?/, ''), rows.length)
    setLoadingMore(false)
    if (res.ok) setMore({ query, rows: [...(extra?.rows ?? []), ...res.data.rows], hasMore: res.data.hasMore })
  }

  const remove = async (row: LeadListRow) => {
    setConfirm(null)
    setRemoved((prev) => new Set(prev).add(row.customerId))
    const res = await onDeleteLead(domainId, row.customerId)
    if (!res?.ok) {
      setRemoved((prev) => {
        const next = new Set(prev)
        next.delete(row.customerId)
        return next
      })
    } else {
      router.refresh()
    }
  }

  const onExport = async () => {
    const res = await onExportLeadsCSV(domainId)
    if (!res?.ok) return
    const data = res.data as { csv: string; filename?: string }
    const url = URL.createObjectURL(new Blob([data.csv], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = data.filename || 'leads.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  const filtered = Boolean(filters.q || filters.stage || filters.agent || filters.channel || filters.overdue || filters.abroad)
  const select = 'h-9 rounded-lg border bg-card px-2.5 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20'

  return (
    <div className="space-y-4">
      {/* Stage tabs with counts */}
      <nav aria-label="Filter by stage" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {[null, ...LEAD_STAGES].map((s) => {
          const active = filters.stage === s
          const count = s ? (page.stageCounts[s] ?? 0) : page.total
          return (
            <button
              key={s ?? 'all'}
              type="button"
              aria-pressed={active}
              onClick={() => apply({ stage: s })}
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors',
                active ? 'border-foreground bg-foreground text-background' : 'bg-card text-muted-foreground hover:text-foreground'
              )}
            >
              {s ? STAGE_SHORT[s] : 'All'}
              <span className={cn('tabular-nums text-xs', active ? 'text-background/70' : 'text-muted-foreground/80')}>{count.toLocaleString('en-US')}</span>
            </button>
          )
        })}
      </nav>

      {/* Search and filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search by name, phone or email"
            aria-label="Search leads"
            className="h-9 w-full rounded-lg border bg-card pl-9 pr-3 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </div>
        <select aria-label="Agent" value={filters.agent ?? ''} onChange={(e) => apply({ agent: e.target.value || null })} className={select}>
          <option value="">Any agent</option>
          <option value="me">Mine</option>
          <option value="none">Unassigned</option>
          {members
            .filter((m) => m.id !== currentUserId)
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
        </select>
        <select
          aria-label="Channel"
          value={filters.channel ?? ''}
          onChange={(e) => apply({ channel: (e.target.value || null) as LeadFilters['channel'] })}
          className={select}
        >
          <option value="">Website and WhatsApp</option>
          <option value="WIDGET">Website only</option>
          <option value="WHATSAPP">WhatsApp only</option>
        </select>
        <select aria-label="Sort" value={filters.sort} onChange={(e) => apply({ sort: e.target.value as LeadSort })} className={select}>
          {Object.entries(LEAD_SORTS).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-pressed={filters.overdue}
          onClick={() => apply({ overdue: !filters.overdue })}
          className={cn(
            'inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium shadow-xs transition-colors',
            filters.overdue ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300' : 'bg-card hover:bg-muted'
          )}
        >
          <CalendarClock className="size-4" aria-hidden /> Overdue
        </button>
        <button
          type="button"
          aria-pressed={filters.abroad}
          onClick={() => apply({ abroad: !filters.abroad })}
          title="Buyers with a foreign phone number"
          className={cn(
            'inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium shadow-xs transition-colors',
            filters.abroad ? 'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/10 dark:text-violet-300' : 'bg-card hover:bg-muted'
          )}
        >
          <Plane className="size-4" aria-hidden /> Abroad
        </button>
        <button
          type="button"
          onClick={() => void onExport()}
          disabled={page.total === 0}
          className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm font-medium shadow-xs hover:bg-muted disabled:opacity-50"
        >
          <Download className="size-4" aria-hidden /> Export CSV
        </button>
      </div>

      {/* Table */}
      <div className="relative overflow-hidden rounded-xl border bg-card shadow-xs" aria-busy={pending}>
        <div className={cn('absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden transition-opacity', pending ? 'opacity-100' : 'opacity-0')} aria-hidden>
          <div className="h-full w-1/3 animate-[inbox-progress_1s_ease-in-out_infinite] bg-primary" />
        </div>
        <div className="overflow-x-auto">
          <table className={cn('w-full text-left text-sm transition-opacity', pending && 'opacity-60')}>
            <thead>
              <tr className="border-b bg-muted/40 text-xs text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">Buyer</th>
                <th className="px-4 py-2.5 font-medium">Stage</th>
                <th className="hidden px-4 py-2.5 font-medium lg:table-cell">Project</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">Agent</th>
                <th className="px-4 py-2.5 font-medium">Next follow-up</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Last activity</th>
                <th className="w-10 px-2 py-2.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-16 text-center">
                    <p className="text-sm font-medium">{filtered ? 'No leads match' : 'No leads yet'}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {filtered ? 'Try another stage, agent or search.' : 'Buyers who leave a phone number or email appear here.'}
                    </p>
                  </td>
                </tr>
              ) : (
                rows.map((l) => {
                  const overdue = l.nextFollowUp && new Date(l.nextFollowUp.dueAt).getTime() < now
                  const whatsapp = l.channel === 'WHATSAPP'
                  return (
                    <tr key={l.id} className="group relative transition-colors hover:bg-muted/40">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <span className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground ring-1 ring-inset ring-border">
                            {initials(l.name)}
                            <span
                              className={cn('absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full text-white ring-2 ring-card', whatsapp ? 'bg-emerald-600' : 'bg-sky-600')}
                              title={whatsapp ? 'WhatsApp' : 'Website chat'}
                            >
                              {whatsapp ? <MessageCircle className="size-2.5" strokeWidth={3} aria-hidden /> : <Globe className="size-2.5" strokeWidth={3} aria-hidden />}
                            </span>
                          </span>
                          <div className="min-w-0">
                            {/* The link covers the whole row. */}
                            <Link href={`/leads/${l.customerId}`} className="block truncate font-medium outline-none after:absolute after:inset-0 focus-visible:underline">
                              {l.name}
                            </Link>
                            <p className="truncate text-xs text-muted-foreground">
                              {l.phone || l.email || 'No contact yet'}
                              {l.country && <span className="ml-1.5 rounded bg-violet-50 px-1 py-px text-[11px] font-medium text-violet-700 dark:bg-violet-500/10 dark:text-violet-300">{l.country}</span>}
                              <span className="sr-only"> · {whatsapp ? 'WhatsApp' : 'Website chat'}</span>
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className={cn('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', STAGE_CHIP[l.status])}>
                          {STAGE_SHORT[l.status]}
                        </span>
                      </td>
                      <td className="hidden max-w-44 truncate px-4 py-3 text-muted-foreground lg:table-cell">{l.project ?? '—'}</td>
                      <td className="hidden whitespace-nowrap px-4 py-3 md:table-cell">{l.agent ?? <span className="text-muted-foreground">Unassigned</span>}</td>
                      <td className="px-4 py-3">
                        {l.nextFollowUp ? (
                          <div className="min-w-0 max-w-56">
                            <p className="truncate">{l.nextFollowUp.title}</p>
                            <p className={cn('text-xs', overdue ? 'font-medium text-rose-700 dark:text-rose-400' : 'text-muted-foreground')} suppressHydrationWarning>
                              {overdue ? 'Overdue · ' : ''}
                              {dueText(l.nextFollowUp.dueAt, new Date(now), timeZone)}
                            </p>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="hidden whitespace-nowrap px-4 py-3 text-muted-foreground sm:table-cell" suppressHydrationWarning>
                        {relative(l.lastActivityAt, now, timeZone)}
                      </td>
                      <td className="relative z-10 px-2 py-3 text-right">
                        <DropdownMenu>
                          <DropdownMenuTrigger className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Actions for ${l.name}`}>
                            <MoreHorizontal className="size-4" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem asChild>
                              <Link href={`/leads/${l.customerId}`}>Open lead</Link>
                            </DropdownMenuItem>
                            <DropdownMenuItem asChild>
                              <Link href={`/conversations/${l.roomId}`}>Open conversation</Link>
                            </DropdownMenuItem>
                            {canDelete && (
                              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setConfirm(l)}>
                                Delete…
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
        {hasMore && (
          <div className="border-t p-3 text-center">
            <button type="button" onClick={() => void loadMore()} disabled={loadingMore} className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline disabled:opacity-60">
              {loadingMore && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {loadingMore ? 'Loading…' : 'Show more leads'}
            </button>
          </div>
        )}
      </div>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirm?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the buyer, their conversations, follow-ups and payment plans. It can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" onClick={() => confirm && void remove(confirm)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
