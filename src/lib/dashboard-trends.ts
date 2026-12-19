/**
 * Pure helpers for the dashboard's trend tiles, activity chart and funnel.
 * No React, DB or server imports so they can be unit tested.
 */

export const TREND_DAYS = 30
export const TREND_CHANNELS = ['WIDGET', 'WHATSAPP'] as const
export type TrendChannel = (typeof TREND_CHANNELS)[number]
export const TREND_METRICS = ['conversations', 'leads', 'visits', 'won'] as const
export type TrendMetric = (typeof TREND_METRICS)[number]

export const TREND_METRIC_LABELS: Record<TrendMetric, string> = {
  conversations: 'Conversations',
  leads: 'Leads',
  visits: 'Visits booked',
  won: 'Sales won',
}
export const TREND_CHANNEL_LABELS: Record<TrendChannel, string> = { WIDGET: 'Website', WHATSAPP: 'WhatsApp' }

/** One raw row from the trends query: how many `metric` events happened on a local day, per channel. */
export type TrendRow = { metric: TrendMetric; channel: TrendChannel; day: string; count: number }

export type TrendDay = { day: string } & Record<TrendChannel, number>
/** Per metric, one entry per local day, oldest first, with zero-filled gaps. */
export type DashboardTrends = { timezone: string; days: string[]; series: Record<TrendMetric, TrendDay[]> }

const isChannel = (v: string): v is TrendChannel => (TREND_CHANNELS as readonly string[]).includes(v)
const isMetric = (v: string): v is TrendMetric => (TREND_METRICS as readonly string[]).includes(v)

/** "YYYY-MM-DD" for `date` as seen in `timeZone`; UTC when the zone is unknown. */
export function localDayKey(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
  } catch {
    return date.toISOString().slice(0, 10)
  }
}

/** Minutes `timeZone` is ahead of UTC at `date`. */
function zoneOffsetMinutes(date: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(date)
      .map((p) => [p.type, Number(p.value)])
  )
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
  return Math.round((asUtc - date.getTime()) / 60000)
}

/** The instant local midnight starts `day` (YYYY-MM-DD) in `timeZone`; UTC midnight for an unknown zone. */
export function zonedMidnight(day: string, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  const guess = Date.UTC(y, m - 1, d)
  try {
    const first = guess - zoneOffsetMinutes(new Date(guess), timeZone) * 60000
    return new Date(guess - zoneOffsetMinutes(new Date(first), timeZone) * 60000)
  } catch {
    return new Date(guess)
  }
}

/** The `count` local days ending today, oldest first. */
export function localDayKeys(now: Date, timeZone: string, count = TREND_DAYS): string[] {
  const [y, m, d] = localDayKey(now, timeZone).split('-').map(Number)
  const keys: string[] = []
  for (let i = count - 1; i >= 0; i--) keys.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10))
  return keys
}

/** Zero-fills the query rows into one series per metric over `days`. Rows outside `days` are ignored. */
export function buildTrends(rows: TrendRow[], days: string[], timezone: string): DashboardTrends {
  const index = new Map(days.map((day, i) => [day, i]))
  const blank = () => days.map((day) => ({ day, WIDGET: 0, WHATSAPP: 0 }))
  const series = { conversations: blank(), leads: blank(), visits: blank(), won: blank() }
  for (const row of rows) {
    const i = index.get(row.day)
    if (i === undefined || !isMetric(row.metric)) continue
    const channel = isChannel(row.channel) ? row.channel : 'WIDGET'
    series[row.metric][i][channel] += Number(row.count) || 0
  }
  return { timezone, days, series }
}

export const dayTotal = (d: TrendDay) => d.WIDGET + d.WHATSAPP

/** Signed percent change; null when there is nothing to compare with. */
export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null
  return Math.round(((current - previous) / previous) * 100)
}

export type WeekTrend = {
  /** Total of the last 7 days (today included). */
  value: number
  /** Total of the 7 days before that. */
  previous: number
  change: number | null
  /** Daily totals for those 14 days, oldest first. */
  spark: number[]
}

export function weekTrend(series: TrendDay[]): WeekTrend {
  const spark = series.slice(-14).map(dayTotal)
  const value = spark.slice(-7).reduce((a, b) => a + b, 0)
  const previous = spark.slice(0, Math.max(0, spark.length - 7)).reduce((a, b) => a + b, 0)
  return { value, previous, change: percentChange(value, previous), spark }
}

/** "+18% vs the week before", "New this week", "Same as the week before". */
export function describeChange(trend: Pick<WeekTrend, 'value' | 'previous' | 'change'>): string {
  if (trend.change === null) return trend.value > 0 ? 'None the week before' : 'No activity yet'
  if (trend.change === 0) return 'Same as the week before'
  return `${trend.change > 0 ? '+' : ''}${trend.change}% vs the week before`
}

export type FunnelStep = { metric: TrendMetric; label: string; count: number; /** Share of the step before, 0-100+. */ rate: number | null }

/** Chats -> leads -> visits -> won over the whole window, with the step-to-step rate. */
export function buildFunnel(trends: DashboardTrends): FunnelStep[] {
  const labels: Record<TrendMetric, string> = { conversations: 'Chats', leads: 'Leads', visits: 'Visits', won: 'Sales' }
  let before: number | null = null
  return TREND_METRICS.map((metric) => {
    const count = trends.series[metric].reduce((sum, d) => sum + dayTotal(d), 0)
    const rate = before === null || before === 0 ? null : Math.round((count / before) * 100)
    before = count
    return { metric, label: labels[metric], count, rate }
  })
}

/** Rounds an axis maximum up to 1, 2, 2.5 or 5 x 10^n so ticks land on friendly numbers. */
export function niceMax(max: number): number {
  if (max <= 4) return 4
  const pow = 10 ** Math.floor(Math.log10(max))
  for (const step of [1, 2, 2.5, 5, 10]) if (step * pow >= max) return step * pow
  return 10 * pow
}

/** Short day label: "19 Dec". */
export function shortDay(key: string): string {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}
