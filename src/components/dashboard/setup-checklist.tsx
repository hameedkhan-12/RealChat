import Link from 'next/link'
import { ArrowRight, Check, Rocket } from 'lucide-react'
import { settingsSlug } from '@/constants/navigation'
import type { SetupStep } from '@/server/onboarding'
import { cn } from '@/lib/utils'

/**
 * Guided setup for a new website. Shown to owners until every required step
 * is done; each step links to the page where it is done.
 */
export function SetupChecklist({ steps, websiteName, welcome }: { steps: SetupStep[]; websiteName: string; welcome?: boolean }) {
  const required = steps.filter((s) => !s.optional)
  if (required.every((s) => s.done)) return null
  const done = steps.filter((s) => s.done).length
  const next = steps.find((s) => !s.done)
  const resolve = (href: string) => href.replace('{settings}', `/settings/${settingsSlug(websiteName)}`)

  return (
    <section aria-labelledby="setup-title" className="rounded-2xl border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Rocket className="size-5" aria-hidden />
          </span>
          <div>
            <h2 id="setup-title" className="text-base font-semibold">
              {welcome ? 'Your workspace is ready. Here is what to do next' : `Finish setting up ${websiteName}`}
            </h2>
            <p className="text-sm text-muted-foreground">
              {done} of {steps.length} done
            </p>
          </div>
        </div>
        {next && (
          <Link
            href={resolve(next.href)}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Next: {next.label.toLowerCase()} <ArrowRight className="size-4" aria-hidden />
          </Link>
        )}
      </div>

      <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
        <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${(done / steps.length) * 100}%` }} />
      </div>

      <ol className="mt-4 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {steps.map((step) => (
          <li key={step.key}>
            <Link
              href={resolve(step.href)}
              className={cn(
                'group flex h-full items-start gap-3 rounded-xl border p-3 transition-colors hover:bg-muted/60',
                step.done && 'bg-muted/40'
              )}
            >
              <span
                className={cn(
                  'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border',
                  step.done ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40'
                )}
              >
                {step.done && <Check className="size-3" aria-hidden />}
              </span>
              <span className="min-w-0">
                <span className={cn('block text-sm font-medium', step.done && 'text-muted-foreground line-through')}>
                  {step.label}
                  {step.optional && <span className="ml-1 font-normal text-muted-foreground">(optional)</span>}
                </span>
                <span className="block text-xs text-muted-foreground">{step.hint}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  )
}
