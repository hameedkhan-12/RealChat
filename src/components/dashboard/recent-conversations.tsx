import Link from 'next/link'
import { FiInbox } from 'react-icons/fi'
import type { DashboardOverview } from '@/actions/dashboard/overview'
import { initials, timeAgo } from '@/lib/dashboard'
import { cn } from '@/lib/utils'
import { EmptyState, Panel } from './panel'

const STATUS: Record<string, { label: string; className: string }> = {
  BOT: { label: 'Assistant', className: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300' },
  WAITING_AGENT: { label: 'Waiting', className: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300' },
  LIVE: { label: 'Live', className: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' },
  CLOSED: { label: 'Closed', className: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
}

export function RecentConversations({ items }: { items: DashboardOverview['recentConversations'] }) {
  return (
    <Panel
      title="Recent conversations"
      description="Latest activity across your domains"
      action={{ label: 'View all', href: '/conversations' }}
    >
      {items.length === 0 ? (
        <EmptyState
          icon={FiInbox}
          title="Your inbox is empty"
          description="New conversations will appear here as visitors message your assistant."
        />
      ) : (
        <ul className="-mx-2 divide-y">
          {items.map((room) => {
            const status = STATUS[room.status] ?? STATUS.CLOSED
            return (
              <li key={room.id}>
                <Link
                  href="/conversations"
                  className="flex items-center gap-3 rounded-lg px-2 py-3 transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
                    aria-hidden
                  >
                    {initials(room.name)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{room.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {room.domainName} · {timeAgo(room.lastActivityAt)}
                    </span>
                  </span>
                  <span className={cn('shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium', status.className)}>
                    {status.label}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}
