import { FiMessageSquare } from 'react-icons/fi'
import { buildBreakdown, type ConversationStats } from '@/lib/dashboard'
import { cn } from '@/lib/utils'
import { EmptyState, Panel } from './panel'

const COLORS = {
  bot: 'bg-sky-500',
  waiting: 'bg-amber-500',
  live: 'bg-emerald-500',
  closed: 'bg-slate-400 dark:bg-slate-500',
} as const

export function ConversationBreakdown({ stats }: { stats: ConversationStats | null }) {
  const segments = buildBreakdown(stats)
  const total = stats?.total ?? 0
  const summary = segments.map((s) => `${s.label}: ${s.count}`).join(', ')

  return (
    <Panel title="Conversation status" description="How your conversations are being handled right now">
      {total === 0 ? (
        <EmptyState
          icon={FiMessageSquare}
          title="No conversations yet"
          description="Once visitors start chatting on your site, you'll see how they're handled here."
          action={{ label: 'Get the embed code', href: '/embed' }}
        />
      ) : (
        <>
          <div
            role="img"
            aria-label={`${total} conversations. ${summary}`}
            className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
          >
            {segments
              .filter((s) => s.count > 0)
              .map((s) => (
                <div
                  key={s.key}
                  className={cn('h-full transition-all', COLORS[s.key])}
                  style={{ width: `${s.percent}%` }}
                />
              ))}
          </div>
          <ul className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            {segments.map((s) => (
              <li key={s.key} className="flex items-start gap-2">
                <span className={cn('mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full', COLORS[s.key])} aria-hidden />
                <div>
                  <p className="text-lg font-semibold leading-tight tabular-nums">{s.count.toLocaleString('en-US')}</p>
                  <p className="text-xs text-muted-foreground">{s.label}</p>
                  <p className="text-[11px] tabular-nums text-muted-foreground/70">{s.percent}%</p>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  )
}
