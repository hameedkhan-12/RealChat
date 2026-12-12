import Link from 'next/link'
import type { IconType } from 'react-icons'
import { FiArrowRight } from 'react-icons/fi'
import { cn } from '@/lib/utils'

export type Tone = 'neutral' | 'blue' | 'green' | 'amber' | 'violet' | 'rose'

/** Icon-chip colours, with dark-mode variants. Shared by the dashboard panels. */
export const TONES: Record<Tone, string> = {
  neutral: 'bg-muted text-foreground',
  blue: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  green: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  amber: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  violet: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  rose: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
}

type Props = {
  title: string
  value: number
  icon: IconType
  tone?: Tone
  href?: string
  hint?: string
  /** Draws attention (amber ring), used when the number means "someone is waiting". */
  highlight?: boolean
}

export function StatCard({ title, value, icon: Icon, tone = 'neutral', href, hint, highlight }: Props) {
  const card = (
    <div
      className={cn(
        'group h-full rounded-2xl border bg-card p-5 shadow-sm transition-all duration-200',
        href && 'hover:-translate-y-0.5 hover:shadow-md',
        highlight && 'ring-2 ring-amber-400/70'
      )}
    >
      <div className="flex items-start justify-between">
        <span className={cn('flex h-10 w-10 items-center justify-center rounded-xl', TONES[tone])}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        {href && (
          <FiArrowRight
            className="h-4 w-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
            aria-hidden
          />
        )}
      </div>
      <p className="mt-4 text-3xl font-bold tabular-nums tracking-tight">{value.toLocaleString('en-US')}</p>
      <p className="mt-0.5 text-sm text-muted-foreground">{title}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground/80">{hint}</p>}
    </div>
  )

  if (!href) return card
  return (
    <Link
      href={href}
      className="block rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`${title}: ${value}`}
    >
      {card}
    </Link>
  )
}
