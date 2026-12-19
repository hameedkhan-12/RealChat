import Link from 'next/link'
import { Bot, Clock, FileText, MoonStar, RotateCcw } from 'lucide-react'
import { onGetSalesReport } from '@/actions/reports'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { CHANNEL_LABELS, formatChange, formatDuration, share } from '@/lib/sales-report'
import { cn } from '@/lib/utils'
import type { SalesReport } from '@/server/reports/sales'
import { PrintButton } from './print-button'

type Search = { domain?: string; period?: string; from?: string; to?: string }

const PERIODS = [
  { value: 'last7', label: 'Last 7 days' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
] as const

const ERRORS: Record<string, string> = {
  FORBIDDEN: 'Only workspace owners can see the sales report.',
  INVALID_DATE_RANGE: 'That date range is not valid.',
  DATE_RANGE_TOO_LARGE: 'Pick a range of 400 days or less.',
}

export default async function SalesReportPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const custom = sp.period === 'custom' && sp.from && sp.to
  const preset = custom ? 'custom' : PERIODS.some((p) => p.value === sp.period) ? (sp.period as 'last7') : 'last30'
  const res = await onGetSalesReport(website.id, custom ? { preset: 'custom', from: sp.from, to: sp.to } : { preset })

  return (
    <PageContainer>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <nav className="flex flex-wrap gap-1 rounded-lg border bg-card p-1 shadow-xs" aria-label="Period">
          {PERIODS.map((p) => (
            <Link
              key={p.value}
              href={`/reports?period=${p.value}`}
              aria-current={preset === p.value ? 'page' : undefined}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition hover:text-foreground',
                preset === p.value && 'bg-primary text-primary-foreground hover:text-primary-foreground'
              )}
            >
              {p.label}
            </Link>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-2">
          <form action="/reports" className="flex items-center gap-2 text-sm">
            <input type="hidden" name="period" value="custom" />
            <input type="date" name="from" defaultValue={sp.from} required aria-label="From" className="h-9 rounded-lg border bg-background px-2 shadow-xs" />
            <span className="text-muted-foreground">to</span>
            <input type="date" name="to" defaultValue={sp.to} required aria-label="To" className="h-9 rounded-lg border bg-background px-2 shadow-xs" />
            <button type="submit" className={cn('h-9 rounded-lg border px-3 font-medium shadow-xs hover:bg-accent', preset === 'custom' && 'border-primary text-primary')}>
              Show
            </button>
          </form>
          <PrintButton />
        </div>
      </div>

      {!res.ok ? (
        <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">{ERRORS[res.error] ?? 'Could not load the report. Try again.'}</div>
      ) : (
        <Report report={res.data} websiteName={website.name} />
      )}
    </PageContainer>
  )
}

function formatRange(from: string, to: string, timezone: string) {
  const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: timezone })
  return `${fmt(new Date(from))} – ${fmt(new Date(new Date(to).getTime() - 1))}`
}

function Report({ report: r, websiteName }: { report: SalesReport; websiteName: string }) {
  const f = r.funnel
  const p = r.previous
  const ownChannel = r.channels.reduce((s, c) => s + c.leads, 0)

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">Sales report · {websiteName}</h2>
        <p className="text-sm text-muted-foreground">
          {formatRange(r.range.from, r.range.to, r.range.timezone)}. Changes compare with the {Math.round((Date.parse(r.range.to) - Date.parse(r.range.from)) / 86_400_000)} days before.
        </p>
      </div>

      <section aria-label="Results" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Conversations" value={f.conversations} prev={p.conversations} />
        <Kpi label="New leads" value={f.capturedLeads} prev={p.capturedLeads} />
        <Kpi label="Qualified" value={f.qualifiedLeads} prev={p.qualifiedLeads} />
        <Kpi label="Visits booked" value={f.siteVisitsScheduled} prev={p.siteVisitsScheduled} />
        <Kpi label="Visits done" value={f.siteVisitsCompleted} prev={p.siteVisitsCompleted} />
        <Kpi label="Deals won" value={f.convertedLeads} prev={p.convertedLeads} highlight />
      </section>

      <Funnel funnel={f} />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card icon={Clock} title="How fast buyers get an answer">
          <Big value={formatDuration(r.speed.medianFirstReplySeconds)} label="typical first reply" />
          <Line label="Typical reply from your team" value={formatDuration(r.speed.medianTeamReplySeconds)} />
          <Line label="Conversations nobody answered" value={r.speed.unanswered} warn={r.speed.unanswered > 0} />
        </Card>
        <Card icon={Bot} title="AI sales assistant">
          {r.ai ? (
            <>
              <Big value={r.ai.conversations} label="conversations it answered" />
              <Line label="Handled without your team" value={`${r.ai.handledAlone} (${share(r.ai.handledAlone, r.ai.conversations)}%)`} />
              <Line label="Handed to your team" value={r.ai.handedToTeam} />
              <Line label="Replies sent" value={r.ai.replies} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">The AI assistant did not answer any chats in this period. Turn it on in Website settings → AI assistant.</p>
          )}
        </Card>
        <Card icon={MoonStar} title="Leads while the office was closed">
          <Big value={r.afterHours.leads} label={`of ${r.afterHours.ofTotal} new leads (${share(r.afterHours.leads, r.afterHours.ofTotal)}%)`} />
          <p className="mt-2 text-sm text-muted-foreground">
            Started outside the working hours set in Availability. Without the chat, these buyers would have waited for the next morning.
          </p>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Where leads came from" className="lg:col-span-1">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1 text-left font-medium">Channel</th>
                <th className="py-1 text-right font-medium">Leads</th>
                <th className="py-1 text-right font-medium">Visits</th>
                <th className="py-1 text-right font-medium">Won</th>
              </tr>
            </thead>
            <tbody>
              {r.channels.map((c) => (
                <tr key={c.channel} className="border-t">
                  <td className="py-2">
                    {CHANNEL_LABELS[c.channel]}
                    <span className="ml-1 text-xs text-muted-foreground">{share(c.leads, ownChannel)}%</span>
                  </td>
                  <td className="py-2 text-right tabular-nums">{c.leads}</td>
                  <td className="py-2 text-right tabular-nums">{c.visits}</td>
                  <td className="py-2 text-right tabular-nums">{c.won}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Link href="/analytics" className="mt-3 inline-block text-sm text-primary hover:underline print:hidden">
            Sources and campaigns →
          </Link>
        </Card>
        <Card icon={FileText} title="Payment-plan links">
          <Big value={r.paymentPlans.created} label="sent to buyers" />
          <Line label="Opened by the buyer" value={`${r.paymentPlans.opened} (${share(r.paymentPlans.opened, r.paymentPlans.created)}%)`} />
          <Line label="Visit booked from the link" value={r.paymentPlans.visitsBooked} />
        </Card>
        <Card icon={RotateCcw} title="Old leads brought back">
          <Big value={r.oldLeads.replied} label={`replied of ${r.oldLeads.messaged} messaged`} />
          <Line label="Still looking" value={r.oldLeads.stillLooking} />
          <Line label="Asked not to be contacted" value={r.oldLeads.optedOut} />
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="overflow-hidden rounded-xl border bg-card shadow-xs lg:col-span-2">
          <div className="border-b px-5 py-3">
            <h3 className="font-semibold">Team</h3>
            <p className="text-xs text-muted-foreground">Leads assigned in this period, and visits, wins and losses on each person&apos;s leads.</p>
          </div>
          {r.team.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">No leads were assigned and no one replied to a buyer in this period.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-5 py-2 text-left font-medium">Person</th>
                    <th className="px-3 py-2 text-right font-medium">Leads</th>
                    <th className="px-3 py-2 text-right font-medium">Visits</th>
                    <th className="px-3 py-2 text-right font-medium">Won</th>
                    <th className="px-3 py-2 text-right font-medium">Lost</th>
                    <th className="px-5 py-2 text-right font-medium">Typical first reply</th>
                  </tr>
                </thead>
                <tbody>
                  {r.team.map((t) => (
                    <tr key={t.userId} className="border-t">
                      <td className="px-5 py-2 font-medium">{t.name}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{t.leads}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{t.visits}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{t.won}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{t.lost}</td>
                      <td className="px-5 py-2 text-right tabular-nums">
                        {formatDuration(t.medianReplySeconds)}
                        {t.replied > 0 && <span className="ml-1 text-xs text-muted-foreground">({t.replied} chats)</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <Card title="Why leads were lost">
          {r.lostReasons.length === 0 ? (
            <p className="text-sm text-muted-foreground">No leads were marked lost in this period.</p>
          ) : (
            <ul className="space-y-2">
              {r.lostReasons.map((l) => (
                <li key={l.reason}>
                  <div className="flex justify-between gap-2 text-sm">
                    <span className="truncate">{l.reason}</span>
                    <span className="tabular-nums text-muted-foreground">{l.count}</span>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-muted">
                    <div className="h-1.5 rounded-full bg-rose-400" style={{ width: `${share(l.count, f.lostLeads || l.count)}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">
        Leads, visits and deals are counted when they happened in this period, so a deal won this week may come from a lead captured last month.
      </p>
    </div>
  )
}

function Kpi({ label, value, prev, highlight }: { label: string; value: number; prev: number; highlight?: boolean }) {
  const c = formatChange(value, prev)
  return (
    <div className={cn('rounded-xl border bg-card p-4 shadow-xs', highlight && 'border-primary/40 bg-primary/5')}>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {c.text && (
        <p
          className={cn(
            'mt-0.5 text-xs font-medium',
            c.tone === 'up' && 'text-emerald-600 dark:text-emerald-400',
            c.tone === 'down' && 'text-rose-600 dark:text-rose-400',
            c.tone === 'flat' && 'text-muted-foreground'
          )}
        >
          {c.text} <span className="font-normal text-muted-foreground">vs {prev}</span>
        </p>
      )}
    </div>
  )
}

function Funnel({ funnel: f }: { funnel: SalesReport['funnel'] }) {
  const steps = [
    { label: 'New leads', value: f.capturedLeads },
    { label: 'Qualified', value: f.qualifiedLeads },
    { label: 'Visit booked', value: f.siteVisitsScheduled },
    { label: 'Visited', value: f.siteVisitsCompleted },
    { label: 'Won', value: f.convertedLeads },
  ]
  const top = Math.max(1, ...steps.map((s) => s.value))
  return (
    <section className="rounded-xl border bg-card p-5 shadow-xs" aria-label="Funnel">
      <div className="flex items-baseline justify-between">
        <h3 className="font-semibold">From lead to deal</h3>
        <p className="text-sm text-muted-foreground">
          {f.conversionRate}% of new leads won{f.lostLeads ? ` · ${f.lostLeads} lost` : ''}
        </p>
      </div>
      <ol className="mt-4 space-y-2">
        {steps.map((s, i) => (
          <li key={s.label} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-3 text-sm">
            <span className="text-muted-foreground">{s.label}</span>
            <div className="h-6 rounded-md bg-muted">
              <div className="h-6 rounded-md bg-primary/80" style={{ width: `${Math.max(s.value ? 2 : 0, (s.value / top) * 100)}%`, opacity: 1 - i * 0.12 }} />
            </div>
            <span className="text-right font-medium tabular-nums">{s.value}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Card({ title, icon: Icon, children, className }: { title: string; icon?: React.ComponentType<{ className?: string }>; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-xl border bg-card p-5 shadow-xs break-inside-avoid', className)}>
      <h3 className="flex items-center gap-2 font-semibold">
        {Icon && <Icon className="size-4 text-muted-foreground" aria-hidden />}
        {title}
      </h3>
      <div className="mt-3">{children}</div>
    </section>
  )
}

function Big({ value, label }: { value: React.ReactNode; label: string }) {
  return (
    <p className="mb-2">
      <span className="text-3xl font-semibold tabular-nums">{value}</span> <span className="text-sm text-muted-foreground">{label}</span>
    </p>
  )
}

function Line({ label, value, warn }: { label: string; value: React.ReactNode; warn?: boolean }) {
  return (
    <div className="flex justify-between gap-3 border-t py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn('font-medium tabular-nums', warn && 'text-amber-600 dark:text-amber-400')}>{value}</span>
    </div>
  )
}
