'use client'
import { UserButton } from '@clerk/nextjs'
import { ChevronRight, Menu } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { pageMeta } from '@/constants/navigation'
import { ThemeSwitch } from './theme-switch'

/** Where am I and what is this page for: group, title and one line of purpose, on every page. */
export function Topbar({ onOpenMenu }: { onOpenMenu(): void }) {
  const pathname = usePathname()
  const meta = pageMeta(pathname)

  return (
    <header className="sticky top-0 z-30 flex min-h-16 shrink-0 items-center gap-3 border-b bg-background/80 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/70 md:px-8">
      <button
        type="button"
        onClick={onOpenMenu}
        className="-ml-1 rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
        aria-label="Open menu"
      >
        <Menu className="size-5" aria-hidden />
      </button>

      <div className="min-w-0 flex-1">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          {meta.group && <span>{meta.group}</span>}
          {meta.parent && (
            <>
              <ChevronRight className="size-3" aria-hidden />
              <Link href={meta.parent.href} className="hover:text-foreground">
                {meta.parent.label}
              </Link>
            </>
          )}
        </nav>
        <h1 className="truncate text-lg font-semibold tracking-tight md:text-xl">{meta.title}</h1>
        {meta.description && <p className="hidden truncate text-sm text-muted-foreground md:block">{meta.description}</p>}
      </div>

      <div className="flex items-center gap-1">
        <ThemeSwitch />
        <div className="ml-1 flex size-9 items-center justify-center">
          <UserButton />
        </div>
      </div>
    </header>
  )
}
