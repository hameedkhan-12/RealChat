import Link from 'next/link'
import type { IconType } from 'react-icons'
import { FiArrowRight } from 'react-icons/fi'
import { cn } from '@/lib/utils'

type PanelProps = {
  title: string
  description?: string
  action?: { label: string; href: string }
  className?: string
  children: React.ReactNode
}

/** Consistent card shell for every dashboard section. */
export function Panel({ title, description, action, className, children }: PanelProps) {
  return (
    <section className={cn('rounded-2xl border bg-card p-5 shadow-sm', className)}>
      <header className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {action && (
          <Link
            href={action.href}
            className="inline-flex shrink-0 items-center gap-1 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {action.label}
            <FiArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        )}
      </header>
      {children}
    </section>
  )
}

type EmptyProps = {
  icon: IconType
  title: string
  description: string
  action?: { label: string; href: string }
}

export function EmptyState({ icon: Icon, title, description, action }: EmptyProps) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-xs text-xs text-muted-foreground">{description}</p>
      {action && (
        <Link href={action.href} className="mt-1 text-xs font-medium text-primary underline-offset-4 hover:underline">
          {action.label}
        </Link>
      )}
    </div>
  )
}
