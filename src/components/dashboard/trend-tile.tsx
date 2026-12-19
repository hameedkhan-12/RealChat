import Link from 'next/link'
import type { IconType } from 'react-icons'
import { FiArrowDownRight, FiArrowRight, FiArrowUpRight, FiMinus } from 'react-icons/fi'
import { describeChange, type WeekTrend } from '@/lib/dashboard-trends'
import { cn } from '@/lib/utils'
import { TONES, type Tone } from './stat-card'

const W = 112
const H = 32

/** 14-day sparkline: the earlier week recedes, this week carries the accent. */
function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null
  const max = Math.max(1, ...values)
  const step = W / (values.length - 1)
  const pts = values.map((v, i) => [i * step, H - 2 - (v / max) * (H - 4)] as const)
  const path = (from: number, to: number) =>
    pts
      .slice(from, to)
      .map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`)
      .join(' ')
  const split = Math.max(0, values.length - 7)
  const [lx, ly] = pts[pts.length - 1]
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="overflow-visible" aria-hidden>
      <path d={path(0, split + 1)} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="stroke-muted-foreground/35" />
      <path d={path(split, values.length)} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="stroke-[#257de0] dark:stroke-[#338ced]" />
      <circle cx={lx} cy={ly} r={3} strokeWidth={2} className="fill-[#257de0] stroke-card dark:fill-[#338ced]" />
    </svg>
  )
}

type Props = {
  title: string
  trend: WeekTrend
  icon: IconType
  tone?: Tone
  href?: string
  /** False when a rise is bad news; colours the change the other way round. */
  upIsGood?: boolean
}

/** A this-week number with its change against the week before and a 14-day line. */
export function TrendTile({ title, trend, icon: Icon, tone = 'neutral', href, upIsGood = true }: Props) {
  const change = trend.change
  const good = change !== null && change !== 0 && change > 0 === upIsGood
  const DeltaIcon = change === null || change === 0 ? FiMinus : change > 0 ? FiArrowUpRight : FiArrowDownRight
  const label = describeChange(trend)

  const body = (
    <div className={cn('group flex h-full flex-col rounded-2xl border bg-card p-5 shadow-sm transition-all duration-200', href && 'hover:-translate-y-0.5 hover:shadow-md')}>
      <div className="flex items-start justify-between">
        <span className={cn('flex h-10 w-10 items-center justify-center rounded-xl', TONES[tone])}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        {href && <FiArrowRight className="h-4 w-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />}
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-3xl font-bold tabular-nums tracking-tight">{trend.value.toLocaleString('en-US')}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{title}</p>
        </div>
        <Sparkline values={trend.spark} />
      </div>
      <p
        className={cn(
          'mt-3 inline-flex items-center gap-1 text-xs font-medium',
          change === null || change === 0 ? 'text-muted-foreground' : good ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
        )}
      >
        <DeltaIcon className="h-3.5 w-3.5" aria-hidden />
        {label}
      </p>
    </div>
  )

  if (!href) return body
  return (
    <Link
      href={href}
      className="block rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`${title}: ${trend.value} in the last 7 days, ${label}`}
    >
      {body}
    </Link>
  )
}
