import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react'
import type { SystemStatus } from '@/server/system-status'
import { cn } from '@/lib/utils'

const ICON = { ok: CheckCircle2, warn: AlertTriangle, fail: XCircle } as const
const TONE = {
  ok: 'text-emerald-600 dark:text-emerald-400',
  warn: 'text-amber-600 dark:text-amber-400',
  fail: 'text-destructive',
} as const

/** Health of this install: database, migrations, schedules, outbox, integrations. */
export function SystemStatusPanel({ status }: { status: SystemStatus }) {
  const problems = status.checks.filter((c) => c.level !== 'ok').length
  return (
    <section aria-labelledby="system" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="system" className="text-sm font-semibold">
          System status{' '}
          <span className={cn('font-normal', problems ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}>
            {problems ? `(${problems} to look at)` : '(all good)'}
          </span>
        </h2>
        <p className="text-xs text-muted-foreground">Also at /api/health/ready for uptime monitors.</p>
      </div>
      <ul className="grid gap-2 rounded-xl border bg-card p-3 md:grid-cols-2">
        {status.checks.map((c) => {
          const Icon = ICON[c.level]
          return (
            <li key={c.key} className="flex items-start gap-2 rounded-lg px-2 py-1.5">
              <Icon className={cn('mt-0.5 size-4 shrink-0', TONE[c.level])} aria-label={c.level} />
              <span className="min-w-0 text-sm">
                <span className="font-medium">{c.label}</span>
                <span className="block text-xs text-muted-foreground">{c.detail}</span>
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
