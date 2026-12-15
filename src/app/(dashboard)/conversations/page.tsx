import { Search } from 'lucide-react'
import Link from 'next/link'
import { onGetDomainChatRooms, type ChatRoomItem } from '@/actions/conversation'
import { onGetAllAccountDomains } from '@/actions/settings'
import { ConversationsRealtime } from '@/components/dashboard/conversations/conversations-realtime'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { cn } from '@/lib/utils'
import { DashboardConversationQuerySchema } from '@/lib/validations/dashboard/conversation-query.schema'

type StatusFilter = 'WAITING_AGENT' | 'LIVE' | 'CLOSED' | 'BOT'

const STATUS: Record<string, { label: string; dot: string; pill: string }> = {
  WAITING_AGENT: { label: 'Waiting for agent', dot: 'bg-amber-500', pill: 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20' },
  LIVE: { label: 'Live', dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20' },
  BOT: { label: 'Assistant', dot: 'bg-primary', pill: 'bg-primary/10 text-primary ring-primary/20' },
  CLOSED: { label: 'Closed', dot: 'bg-muted-foreground/50', pill: 'bg-muted text-muted-foreground ring-border' },
}

const FILTERS: { value?: StatusFilter; label: string }[] = [
  { label: 'All' },
  { value: 'WAITING_AGENT', label: 'Waiting' },
  { value: 'LIVE', label: 'Live' },
  { value: 'BOT', label: 'Assistant' },
  { value: 'CLOSED', label: 'Closed' },
]

function query(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v)
  const qs = sp.toString()
  return qs ? `?${qs}` : '?'
}

function relative(date: Date): string {
  const mins = Math.round((Date.now() - date.getTime()) / 60_000)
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

function Row({ room }: { room: ChatRoomItem }) {
  const name = room.customer.name || room.customer.email || room.customer.phone || 'Anonymous visitor'
  const status = STATUS[room.status] ?? STATUS.CLOSED!
  const at = new Date(room.lastActivityAt ?? room.createdAt)
  return (
    <li>
      <Link href={`/conversations/${room.id}`} className="flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
        <span className="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">
          {initials(name)}
          <span className={cn('absolute -bottom-0.5 -right-0.5 size-3 rounded-full ring-2 ring-card', status.dot)} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className="truncate text-sm font-semibold">{name}</span>
            <time dateTime={at.toISOString()} className="shrink-0 text-xs tabular-nums text-muted-foreground" title={at.toLocaleString()}>
              {relative(at)}
            </time>
          </span>
          <span className="mt-0.5 block truncate text-sm text-muted-foreground">{room.latestMessage || 'No messages yet'}</span>
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className={cn('inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset', status.pill)}>{status.label}</span>
            {room.project && <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{room.project.name}</span>}
          </span>
        </span>
      </Link>
    </li>
  )
}

export default async function ConversationsPage({
  searchParams,
}: {
  searchParams: Promise<{ domain?: string; cursor?: string; status?: string; search?: string }>
}) {
  const sp = await searchParams
  const parsedStatus = DashboardConversationQuerySchema.shape.status.safeParse(sp.status)
  const status = parsedStatus.success ? parsedStatus.data : undefined
  const search = typeof sp.search === 'string' ? sp.search.trim() : ''
  const cursor = typeof sp.cursor === 'string' ? sp.cursor : undefined

  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const data = await onGetDomainChatRooms(website.id, status, search || undefined, cursor, 20)
  const rooms: ChatRoomItem[] = data?.ok && data.data ? data.data.items : []
  const nextCursor = data?.ok && data.data ? data.data.nextCursor : null
  const base = { status, search: search || undefined }

  return (
    <PageContainer>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
        <nav aria-label="Filter by status" className="inline-flex w-fit gap-1 overflow-x-auto rounded-lg border bg-muted/50 p-1">
          {FILTERS.map((f) => {
            const active = f.value === status
            return (
              <Link
                key={f.label}
                href={query({ ...base, status: f.value })}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                  active ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {f.label}
              </Link>
            )
          })}
        </nav>
        <ConversationsRealtime domainId={website.id} />
        </div>
        <form method="GET" className="relative w-full md:w-80">
          {status && <input type="hidden" name="status" value={status} />}
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            name="search"
            defaultValue={search}
            placeholder="Search by name or email"
            aria-label="Search conversations"
            className="h-9 w-full rounded-lg border bg-card pl-9 pr-3 text-sm shadow-xs outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </form>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card shadow-xs">
        {rooms.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="text-sm font-medium">{search || status ? 'No conversations match' : 'No conversations yet'}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {search || status ? 'Try another filter or search.' : 'Chats from your website widget and WhatsApp appear here.'}
            </p>
          </div>
        ) : (
          <ul className="divide-y">
            {rooms.map((room) => (
              <Row key={room.id} room={room} />
            ))}
          </ul>
        )}
        {nextCursor && (
          <div className="border-t p-3 text-center">
            <Link href={query({ ...base, cursor: nextCursor })} className="text-sm font-medium text-primary hover:underline">
              Show older conversations
            </Link>
          </div>
        )}
      </div>
    </PageContainer>
  )
}
