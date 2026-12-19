'use client'

import { useMemo, useState } from 'react'
import { FiArrowRight, FiBarChart2 } from 'react-icons/fi'
import {
  buildFunnel,
  dayTotal,
  niceMax,
  shortDay,
  TREND_CHANNEL_LABELS,
  TREND_CHANNELS,
  TREND_METRIC_LABELS,
  TREND_METRICS,
  type DashboardTrends,
  type TrendChannel,
  type TrendMetric,
} from '@/lib/dashboard-trends'
import { cn } from '@/lib/utils'
import { Panel } from './panel'

/** Validated pair (blue, aqua): website stacks at the baseline, WhatsApp above it. */
const FILL: Record<TrendChannel, string> = {
  WIDGET: 'bg-[#257de0] dark:bg-[#338ced]',
  WHATSAPP: 'bg-[#00b894] dark:bg-[#00a888]',
}
const PLOT_H = 176

export function ActivityChart({ trends }: { trends: DashboardTrends }) {
  const [metric, setMetric] = useState<TrendMetric>('leads')
  const [active, setActive] = useState<number | null>(null)

  const series = trends.series[metric]
  const { max, totals } = useMemo(() => {
    const totals = { WIDGET: 0, WHATSAPP: 0 } as Record<TrendChannel, number>
    let peak = 0
    for (const d of series) {
      totals.WIDGET += d.WIDGET
      totals.WHATSAPP += d.WHATSAPP
      peak = Math.max(peak, dayTotal(d))
    }
    return { max: niceMax(peak), totals }
  }, [series])
  const funnel = useMemo(() => buildFunnel(trends), [trends])
  const total = totals.WIDGET + totals.WHATSAPP
  const ticks = [max, max / 2, 0]
  const hovered = active === null ? null : series[active]
  const label = TREND_METRIC_LABELS[metric].toLowerCase()

  return (
    <Panel title="Last 30 days" description="By day, split by where the buyer came from." action={{ label: 'Sales report', href: '/reports' }}>
      {/* Metric switch */}
      <div role="tablist" aria-label="Choose what to chart" className="mb-4 inline-flex flex-wrap gap-1 rounded-lg bg-muted p-1">
        {TREND_METRICS.map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={m === metric}
            onClick={() => {
              setMetric(m)
              setActive(null)
            }}
            className={cn(
              'rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              m === metric ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {TREND_METRIC_LABELS[m]}
          </button>
        ))}
      </div>

      {/* Legend with totals; identity never rests on colour alone */}
      <div className="mb-3 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <span>
          <span className="text-lg font-semibold tabular-nums text-foreground">{total.toLocaleString('en-US')}</span> {label}
        </span>
        {TREND_CHANNELS.map((c) => (
          <span key={c} className="inline-flex items-center gap-1.5">
            <span className={cn('h-2.5 w-2.5 rounded-sm', FILL[c])} aria-hidden />
            {TREND_CHANNEL_LABELS[c]} <span className="font-medium tabular-nums text-foreground">{totals[c].toLocaleString('en-US')}</span>
          </span>
        ))}
      </div>

      {/* Plot */}
      <div className="relative pl-8" onMouseLeave={() => setActive(null)}>
        {ticks.map((t, i) => (
          <div key={t} className="pointer-events-none absolute inset-x-0 flex items-center" style={{ top: (i * PLOT_H) / 2 }}>
            <span className="w-8 -translate-y-1/2 pr-2 text-right text-[10px] tabular-nums text-muted-foreground">{t.toLocaleString('en-US')}</span>
            <span className={cn('h-px flex-1 -translate-y-1/2', t === 0 ? 'bg-border' : 'bg-border/50')} />
          </div>
        ))}
        <div className="relative flex items-end gap-[2px]" style={{ height: PLOT_H }} aria-hidden>
          {series.map((d, i) => {
            const t = dayTotal(d)
            return (
              <div
                key={d.day}
                className="flex h-full flex-1 cursor-default flex-col-reverse items-stretch gap-[2px]"
                onMouseEnter={() => setActive(i)}
              >
                {TREND_CHANNELS.map((c, ci) => {
                  if (d[c] === 0) return null
                  const top = TREND_CHANNELS.slice(ci + 1).every((next) => d[next] === 0)
                  return (
                    <div
                      key={c}
                      className={cn(FILL[c], top && 'rounded-t-[4px]', 'transition-opacity', active !== null && active !== i && 'opacity-40')}
                      style={{ height: `${(d[c] / max) * 100}%` }}
                    />
                  )
                })}
                {t === 0 && <div className="h-[2px] rounded-full bg-border" />}
              </div>
            )
          })}
          {hovered && active !== null && (
            <div
              className="pointer-events-none absolute top-0 z-10 w-40 rounded-lg border bg-popover p-2.5 text-xs shadow-md"
              style={{
                left: `${((active + 0.5) / series.length) * 100}%`,
                transform: active > series.length / 2 ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)',
              }}
            >
              <p className="mb-1.5 font-medium text-foreground">{shortDay(hovered.day)}</p>
              {TREND_CHANNELS.map((c) => (
                <p key={c} className="flex items-center justify-between gap-2 text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn('h-2 w-2 rounded-sm', FILL[c])} aria-hidden />
                    {TREND_CHANNEL_LABELS[c]}
                  </span>
                  <span className="tabular-nums text-foreground">{hovered[c]}</span>
                </p>
              ))}
              <p className="mt-1 flex justify-between border-t pt-1 font-medium text-foreground">
                <span>Total</span>
                <span className="tabular-nums">{dayTotal(hovered)}</span>
              </p>
            </div>
          )}
        </div>

        <div className="mt-2 flex justify-between text-[10px] text-muted-foreground" aria-hidden>
          {[0, 7, 14, 21, series.length - 1].map((i) => (
            <span key={i}>{i === series.length - 1 ? 'Today' : shortDay(series[i].day)}</span>
          ))}
        </div>

        {total === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center pl-8">
            <p className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-xs text-muted-foreground shadow-sm">
              <FiBarChart2 className="h-4 w-4" aria-hidden />
              No {label} in the last 30 days yet.
            </p>
          </div>
        )}
      </div>

      {/* Same data as a table, for screen readers */}
      <table className="sr-only">
        <caption>
          {TREND_METRIC_LABELS[metric]} per day, last 30 days ({trends.timezone})
        </caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            {TREND_CHANNELS.map((c) => (
              <th key={c} scope="col">
                {TREND_CHANNEL_LABELS[c]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {series.map((d) => (
            <tr key={d.day}>
              <th scope="row">{shortDay(d.day)}</th>
              {TREND_CHANNELS.map((c) => (
                <td key={c}>{d[c]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {/* Funnel strip: where buyers drop off */}
      <div className="mt-5 border-t pt-4">
        <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">From chat to sale</p>
        <ol className="grid grid-cols-2 gap-3 sm:flex sm:items-stretch sm:gap-0">
          {funnel.map((step, i) => (
            <li key={step.metric} className="flex items-center sm:flex-1">
              {i > 0 && (
                <span className="hidden flex-col items-center px-2 text-[10px] text-muted-foreground sm:flex" aria-hidden>
                  <FiArrowRight className="h-3.5 w-3.5" />
                </span>
              )}
              <div className="flex-1 rounded-xl bg-muted/60 px-3 py-2.5">
                <p className="text-xl font-semibold tabular-nums">{step.count.toLocaleString('en-US')}</p>
                <p className="text-xs text-muted-foreground">
                  {step.label}
                  {i > 0 && (
                    <span className="ml-1 font-medium text-foreground">
                      {step.rate === null ? '' : `· ${step.rate}%`}
                      <span className="sr-only"> of {funnel[i - 1].label.toLowerCase()}</span>
                    </span>
                  )}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </Panel>
  )
}
