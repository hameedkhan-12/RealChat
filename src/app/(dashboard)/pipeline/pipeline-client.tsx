'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState, useTransition } from 'react'
import type { LeadStatus } from '@prisma/client'
import { CalendarClock, GripVertical, Loader2, MoreHorizontal, Search } from 'lucide-react'
import { toast } from 'sonner'
import { onChangeLeadStatus, onGetLeadsPage } from '@/actions/leads'
import { LostReasonDialog } from '@/components/dashboard/leads/lost-reason-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { dueText } from '@/lib/chat-time'
import { allowedLeadTransitions } from '@/lib/lead-stages'
import { STAGE_CHIP, STAGE_SHORT, leadFiltersQuery, type LeadFilters, type LeadListRow } from '@/lib/leads-list'
import { cn } from '@/lib/utils'

type Board = { rows: LeadListRow[]; stageCounts: Partial<Record<LeadStatus, number>>; total: number }

type Props = {
  domainId: string
  filters: LeadFilters
  board: Board
  members: { id: string; name: string }[]
  role: 'OWNER' | 'AGENT'
  timeZone: string
  nowIso: string
}

const OPEN_STAGES: LeadStatus[] = ['NEW', 'CONTACTED', 'QUALIFIED', 'SITE_VISIT_SCHEDULED', 'SITE_VISIT_COMPLETED', 'NEGOTIATION']
const CLOSED_STAGES: LeadStatus[] = ['CONVERTED', 'LOST']
const SEARCH_DEBOUNCE_MS = 300

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?'
}

function ago(iso: string, now: number) {
  const mins = Math.round((now - new Date(iso).getTime()) / 60_000)
  if (mins < 60) return mins < 1 ? 'just now' : `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  return days < 60 ? `${days}d ago` : `${Math.round(days / 30)}mo ago`
}

export function PipelineClient({ domainId, filters, board, members, role, timeZone, nowIso }: Props) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [search, setSearch] = useState(filters.q)
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Cards and counts change locally on a move; a new board from the server starts over.
  const [state, setState] = useState({ board, rows: board.rows, counts: board.stageCounts })
  if (state.board !== board) setState({ board, rows: board.rows, counts: board.stageCounts })
  const { rows, counts } = state
  const [dragging, setDragging] = useState<LeadListRow | null>(null)
  const [over, setOver] = useState<LeadStatus | null>(null)
  const [losing, setLosing] = useState<LeadListRow | null>(null)
  const [loadingStage, setLoadingStage] = useState<LeadStatus | null>(null)
  const now = new Date(nowIso)
  const query = leadFiltersQuery(filters)

  const apply = (patch: Partial<LeadFilters>) =>
    startTransition(() => router.replace(`/pipeline${leadFiltersQuery({ ...filters, ...patch })}`, { scroll: false }))

  const onSearch = (value: string) => {
    setSearch(value)
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => apply({ q: value.trim() }), SEARCH_DEBOUNCE_MS)
  }

  const canMove = (row: LeadListRow, to: LeadStatus) => row.status !== to && allowedLeadTransitions(row.status, role).includes(to)

  const place = (rowId: string, from: LeadStatus, to: LeadStatus) =>
    setState((s) => ({
      ...s,
      rows: s.rows.map((r) => (r.id === rowId ? { ...r, status: to } : r)),
      counts: { ...s.counts, [from]: (s.counts[from] ?? 1) - 1, [to]: (s.counts[to] ?? 0) + 1 },
    }))

  const move = (row: LeadListRow, to: LeadStatus, lostReason: string | null = null) => {
    if (!canMove(row, to)) return
    if (to === 'LOST' && !losing) return setLosing(row)
    setLosing(null)
    place(row.id, row.status, to)
    void onChangeLeadStatus(row.id, { status: to, lostReason, note: lostReason }).then((res) => {
      if (res.ok) return toast.success(`${row.name} moved to ${STAGE_SHORT[to]}`)
      place(row.id, to, row.status)
      toast.error(res.error === 'INVALID_LEAD_TRANSITION' ? `${row.name} can't go from ${STAGE_SHORT[row.status]} to ${STAGE_SHORT[to]}.` : 'Could not move the lead. Try again.')
    })
  }

  const showMore = async (stage: LeadStatus) => {
    setLoadingStage(stage)
    const loaded = rows.filter((r) => r.status === stage).length
    const res = await onGetLeadsPage(domainId, leadFiltersQuery({ ...filters, stage }).replace(/^\?/, ''), loaded)
    setLoadingStage(null)
    if (!res.ok) return toast.error('Could not load more leads.')
    setState((s) => {
      const have = new Set(s.rows.map((r) => r.id))
      return { ...s, rows: [...s.rows, ...res.data.rows.filter((r) => !have.has(r.id))] }
    })
  }

  const filtered = Boolean(filters.q || filters.agent || filters.channel || filters.overdue || filters.abroad)
  const select = 'h-9 rounded-lg border bg-card px-2.5 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20'
  const total = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0)

  const column = (stage: LeadStatus, compact = false) => {
    const cards = rows.filter((r) => r.status === stage)
    const count = counts[stage] ?? 0
    const droppable = dragging ? canMove(dragging, stage) : false
    return (
      <div
        key={stage}
        onDragOver={(e) => {
          if (!droppable) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          if (over !== stage) setOver(stage)
        }}
        onDragLeave={() => over === stage && setOver(null)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(null)
          if (dragging && droppable) move(dragging, stage)
          setDragging(null)
        }}
        className={cn(
          'flex min-h-0 flex-col rounded-xl border bg-muted/40 transition-colors',
          compact ? 'max-h-[calc(50%-0.25rem)]' : 'h-full',
          dragging && !droppable && dragging.status !== stage && 'opacity-50',
          droppable && 'border-dashed border-primary/50',
          over === stage && 'bg-primary/5 ring-2 ring-primary/30',
        )}
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
          <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', STAGE_CHIP[stage])}>{STAGE_SHORT[stage]}</span>
          <span className="text-xs font-medium tabular-nums text-muted-foreground">{count}</span>
        </div>
        <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
          {cards.length === 0 && <li className="px-1 py-3 text-center text-xs text-muted-foreground">{droppable ? 'Drop here' : 'None'}</li>}
          {cards.map((r) => {
            const due = r.nextFollowUp
            const overdue = due ? new Date(due.dueAt).getTime() < now.getTime() : false
            const targets = allowedLeadTransitions(r.status, role)
            return (
              <li
                key={r.id}
                draggable={targets.length > 0}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', r.id)
                  setDragging(r)
                }}
                onDragEnd={() => {
                  setDragging(null)
                  setOver(null)
                }}
                className={cn(
                  'group rounded-lg border bg-card p-2.5 shadow-xs transition-shadow hover:shadow-sm',
                  targets.length > 0 && 'cursor-grab active:cursor-grabbing',
                  dragging?.id === r.id && 'opacity-40',
                )}
              >
                <div className="flex items-start gap-1.5">
                  <div className="min-w-0 flex-1">
                    <Link href={`/leads/${r.customerId}`} className="block truncate text-sm font-medium hover:underline" draggable={false}>
                      {r.name}
                    </Link>
                    {(r.project || r.phone) && <p className="truncate text-xs text-muted-foreground">{r.project ?? r.phone}</p>}
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      className="-mr-1 -mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-60 hover:bg-muted hover:text-foreground group-hover:opacity-100"
                      aria-label={`Actions for ${r.name}`}
                    >
                      <MoreHorizontal className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                      {targets.length > 0 && <DropdownMenuLabel className="text-xs text-muted-foreground">Move to</DropdownMenuLabel>}
                      {targets.map((t) => (
                        <DropdownMenuItem key={t} onSelect={() => move(r, t)}>
                          {STAGE_SHORT[t]}
                        </DropdownMenuItem>
                      ))}
                      {targets.length > 0 && <DropdownMenuSeparator />}
                      <DropdownMenuItem asChild>
                        <Link href={`/leads/${r.customerId}`}>Open lead</Link>
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <Link href={`/conversations/${r.roomId}`}>Open chat</Link>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {due && (
                  <p className={cn('mt-1.5 flex items-center gap-1 truncate text-xs', overdue ? 'font-medium text-rose-600 dark:text-rose-400' : 'text-muted-foreground')}>
                    <CalendarClock className="size-3 shrink-0" />
                    <span className="truncate">
                      {overdue ? 'Overdue · ' : ''}
                      {dueText(due.dueAt, now, timeZone)}
                    </span>
                  </p>
                )}
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>{ago(r.lastActivityAt, now.getTime())}</span>
                  {r.agent ? (
                    <span title={r.agent} className="flex size-5 items-center justify-center rounded-full bg-primary/10 text-[9px] font-semibold text-primary">
                      {initials(r.agent)}
                    </span>
                  ) : (
                    <span>Unassigned</span>
                  )}
                </div>
              </li>
            )
          })}
          {count > cards.length && (
            <li>
              <button
                type="button"
                onClick={() => showMore(stage)}
                disabled={loadingStage === stage}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                {loadingStage === stage && <Loader2 className="size-3 animate-spin" />}
                Show {Math.min(count - cards.length, 50)} more
              </button>
            </li>
          )}
        </ul>
      </div>
    )
  }

  return (
    <div className="flex h-[calc(100dvh-13rem)] min-h-[520px] flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search by name or phone"
            aria-label="Search leads"
            className="h-9 w-full rounded-lg border bg-card pl-9 pr-3 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </label>
        <div className="inline-flex rounded-lg border bg-card p-0.5 shadow-xs">
          {[
            { value: null, label: 'Everyone' },
            { value: 'me', label: 'Mine' },
            { value: 'none', label: 'Unassigned' },
          ].map((o) => (
            <button
              key={o.label}
              type="button"
              aria-pressed={filters.agent === o.value}
              onClick={() => apply({ agent: o.value })}
              className={cn('rounded-md px-2.5 py-1 text-sm font-medium transition-colors', filters.agent === o.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}
            >
              {o.label}
            </button>
          ))}
        </div>
        {members.length > 1 && (
          <select
            aria-label="Agent"
            value={filters.agent && filters.agent !== 'me' && filters.agent !== 'none' ? filters.agent : ''}
            onChange={(e) => apply({ agent: e.target.value || null })}
            className={select}
          >
            <option value="">Any agent</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          aria-pressed={filters.overdue}
          onClick={() => apply({ overdue: !filters.overdue })}
          className={cn(
            'inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium shadow-xs transition-colors',
            filters.overdue ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300' : 'bg-card hover:bg-muted',
          )}
        >
          <CalendarClock className="size-4" /> Overdue
        </button>
        <p className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
          {pending && <Loader2 className="size-4 animate-spin" />}
          <span>
            <span className="font-semibold text-foreground">{total.toLocaleString('en-US')}</span> lead{total === 1 ? '' : 's'}
            {filtered && (
              <>
                {' · '}
                <button
                  type="button"
                  className="font-medium text-primary hover:underline"
                  onClick={() => {
                    setSearch('')
                    apply({ q: '', agent: null, channel: null, overdue: false, abroad: false })
                  }}
                >
                  Clear filters
                </button>
              </>
            )}
          </span>
        </p>
      </div>

      <p className="-mt-2 flex items-center gap-1 text-xs text-muted-foreground">
        <GripVertical className="size-3.5" /> Drag a card to move it, or use its menu.
      </p>

      <div className="grid min-h-0 flex-1 auto-cols-[minmax(164px,1fr)] grid-flow-col gap-2.5 overflow-x-auto pb-1" aria-busy={pending}>
        {OPEN_STAGES.map((s) => column(s))}
        <div className="flex min-h-0 flex-col gap-2">{CLOSED_STAGES.map((s) => column(s, true))}</div>
      </div>

      {losing && (
        <LostReasonDialog name={losing.name} open onConfirm={(reason) => move(losing, 'LOST', reason)} onCancel={() => setLosing(null)} />
      )}
    </div>
  )
}
