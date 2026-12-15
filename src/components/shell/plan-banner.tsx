import Link from 'next/link'
import { AlertTriangle, Clock } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { PlanNotice } from '@/lib/plans'


/** One line above every page when the trial is ending, has ended or payment is late. */
export function PlanBanner({ notice }: { notice: PlanNotice | null }) {
  if (!notice) return null
  const urgent = notice.kind !== 'trial' || notice.daysLeft <= 3
  const text =
    notice.kind === 'trial'
      ? `${notice.daysLeft} ${notice.daysLeft === 1 ? 'day' : 'days'} left in your free trial.`
      : notice.kind === 'past_due'
        ? 'Your payment is overdue.'
        : notice.cancelled
          ? 'Your plan is cancelled. The AI agent and follow-ups are paused.'
          : 'Your free trial has ended. The AI agent and follow-ups are paused.'
  const Icon = notice.kind === 'trial' ? Clock : AlertTriangle
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b px-4 py-2 text-center text-sm',
        urgent
          ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100'
          : 'border-primary/20 bg-primary/5 text-foreground'
      )}
    >
      <span className="inline-flex items-center gap-2">
        <Icon className="size-4 shrink-0" aria-hidden /> {text}
      </span>
      <Link href="/billing" className="font-medium underline underline-offset-4 hover:no-underline">
        {notice.kind === 'trial' ? 'See plans' : 'Choose a plan'}
      </Link>
    </div>
  )
}
