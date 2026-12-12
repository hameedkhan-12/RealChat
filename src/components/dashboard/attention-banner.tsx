import Link from 'next/link'
import type { IconType } from 'react-icons'
import { FiArrowRight } from 'react-icons/fi'

export type AttentionItem = {
  key: string
  icon: IconType
  title: string
  description: string
  href: string
}

/** Things a human should act on now. Renders nothing when there is nothing to do. */
export function AttentionBanner({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) return null
  return (
    <section aria-label="Needs your attention" className="grid gap-3 md:grid-cols-2">
      {items.map(({ key, icon: Icon, title, description, href }) => (
        <Link
          key={key}
          href={href}
          className="group flex items-center gap-4 rounded-2xl border border-amber-200 bg-gradient-to-r from-amber-50 to-orange-50 p-4 shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-amber-900/60 dark:from-amber-950/40 dark:to-orange-950/30"
        >
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white shadow-sm">
            <Icon className="h-5 w-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-amber-950 dark:text-amber-100">{title}</span>
            <span className="block text-xs text-amber-800/80 dark:text-amber-200/70">{description}</span>
          </span>
          <FiArrowRight
            className="h-4 w-4 shrink-0 text-amber-700 transition-transform group-hover:translate-x-0.5 dark:text-amber-300"
            aria-hidden
          />
        </Link>
      ))}
    </section>
  )
}
