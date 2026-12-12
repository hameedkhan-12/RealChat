import { FiTarget } from 'react-icons/fi'
import { buildLeadStageRows } from '@/lib/dashboard'
import { cn } from '@/lib/utils'
import { EmptyState, Panel } from './panel'

const BAR: Record<string, string> = {
  CONVERTED: 'bg-emerald-500',
  LOST: 'bg-rose-400',
}

export function LeadsSnapshot({ byStatus }: { byStatus: Record<string, number> }) {
  const { rows, total } = buildLeadStageRows(byStatus)
  return (
    <Panel
      title="Lead pipeline"
      description={total > 0 ? `${total.toLocaleString('en-US')} leads in total` : undefined}
      action={{ label: 'Open pipeline', href: '/pipeline' }}
    >
      {total === 0 ? (
        <EmptyState
          icon={FiTarget}
          title="No leads yet"
          description="Leads are created when a visitor finishes your questionnaire."
          action={{ label: 'Edit your flow', href: '/flow' }}
        />
      ) : (
        <ul className="space-y-2.5">
          {rows.map((row) => (
            <li key={row.status} className="grid grid-cols-[110px_1fr_28px] items-center gap-3 text-xs">
              <span className="truncate text-muted-foreground">{row.label}</span>
              <span className="h-2 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn('block h-full rounded-full', BAR[row.status] ?? 'bg-sky-500')}
                  style={{ width: `${row.width}%` }}
                />
              </span>
              <span className="text-right font-medium tabular-nums">{row.count}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
