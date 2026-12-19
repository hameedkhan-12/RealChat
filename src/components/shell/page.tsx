import { cn } from '@/lib/utils'

/**
 * Scrolling content area with the dashboard's standard width and padding.
 * Full-height tools (inbox thread, lead detail) skip it and fill the main area.
 */
export function PageContainer({ children, className, wide }: { children: React.ReactNode; className?: string; wide?: boolean }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto print:overflow-visible">
      <div className={cn('mx-auto w-full space-y-6 px-4 py-6 md:px-8 md:py-8', wide ? 'max-w-[1600px]' : 'max-w-7xl', className)}>{children}</div>
    </div>
  )
}

/** Shown when the account has no website yet: every page needs one. */
export function NoWebsite() {
  return (
    <div className="rounded-2xl border border-dashed bg-card px-6 py-14 text-center">
      <p className="text-base font-semibold">Add your website to get started</p>
      <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
        Use the website switcher at the top of the sidebar. Leads, conversations and settings are kept separately for each website.
      </p>
    </div>
  )
}
