import Link from 'next/link'
import type { IconType } from 'react-icons'
import { FiCalendar, FiCheckCircle, FiHome, FiUserPlus } from 'react-icons/fi'
import type { TodayAgenda } from '@/server/dashboard-trends'
import { timeAgo } from '@/lib/dashboard'
import { cn } from '@/lib/utils'
import { Panel } from './panel'
import { TONES, type Tone } from './stat-card'

function clock(iso: string, timeZone: string) {
  const opts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true }
  try {
    return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone }).format(new Date(iso))
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: 'UTC' }).format(new Date(iso))
  }
}

/** "in 5 hr", "in 1 day 3 hr". */
function endsIn(iso: string, now: Date) {
  const hours = Math.max(1, Math.round((new Date(iso).getTime() - now.getTime()) / 3_600_000))
  if (hours < 24) return `ends in ${hours} hr`
  const days = Math.floor(hours / 24)
  return `ends in ${days} day${days === 1 ? '' : 's'}${hours % 24 ? ` ${hours % 24} hr` : ''}`
}

type Row = { key: string; href: string; primary: string; secondary: string }

function Group({ icon: Icon, tone, title, count, more, rows }: { icon: IconType; tone: Tone; title: string; count: number; more: { label: string; href: string }; rows: Row[] }) {
  if (count === 0) return null
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <span className={cn('flex h-6 w-6 items-center justify-center rounded-md', TONES[tone])}>
          <Icon className="h-3.5 w-3.5" aria-hidden />
        </span>
        <h3 className="flex-1 text-sm font-medium">
          {title} <span className="tabular-nums text-muted-foreground">({count})</span>
        </h3>
        {count > rows.length && (
          <Link href={more.href} className="text-xs font-medium text-muted-foreground hover:text-foreground">
            {more.label}
          </Link>
        )}
      </div>
      <ul className="space-y-1">
        {rows.map((r) => (
          <li key={r.key}>
            <Link
              href={r.href}
              className="flex items-baseline justify-between gap-3 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate">{r.primary}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{r.secondary}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** What needs doing today, so an agent knows where to start. */
export function TodayPanel({ today, now = new Date() }: { today: TodayAgenda; now?: Date }) {
  const nothing = today.visitsCount === 0 && today.holdsCount === 0 && today.newLeadsCount === 0
  return (
    <Panel title="Today" description="Visits, holds and new leads that need you.">
      {nothing ? (
        <div className="flex items-center gap-3 rounded-xl border border-dashed px-4 py-5 text-sm text-muted-foreground">
          <FiCheckCircle className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
          Nothing waiting. No visits today, no holds ending soon and every new lead has been contacted.
        </div>
      ) : (
        <div className="space-y-4">
          <Group
            icon={FiCalendar}
            tone="violet"
            title="Visits today"
            count={today.visitsCount}
            more={{ label: 'All visits', href: '/appointments' }}
            rows={today.visits.map((v) => ({ key: v.id, href: '/appointments', primary: v.name, secondary: clock(v.startsAt, v.timezone) }))}
          />
          <Group
            icon={FiHome}
            tone="amber"
            title="Holds ending soon"
            count={today.holdsCount}
            more={{ label: 'Projects', href: '/projects' }}
            rows={today.holdsEnding.map((u) => ({
              key: u.id,
              href: `/projects/${u.projectId}/units`,
              primary: `${u.code} · ${u.leadName ?? u.projectName}`,
              secondary: endsIn(u.heldUntil, now),
            }))}
          />
          <Group
            icon={FiUserPlus}
            tone="blue"
            title="New leads not contacted"
            count={today.newLeadsCount}
            more={{ label: 'Pipeline', href: '/pipeline' }}
            rows={today.newLeads.map((l) => ({ key: l.id, href: `/leads/${l.customerId}`, primary: l.name, secondary: timeAgo(l.createdAt, now) }))}
          />
        </div>
      )}
    </Panel>
  )
}
