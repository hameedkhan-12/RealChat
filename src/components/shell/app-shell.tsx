'use client'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { TooltipProvider } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { SIDEBAR_COOKIE, WEBSITE_COOKIE, writeCookie } from '@/lib/website-cookie'
import { SidebarContent } from './sidebar'
import { Topbar } from './topbar'
import { PlanBanner } from './plan-banner'
import type { PlanNotice } from '@/lib/plans'
import { WebsiteProvider, type Website } from './website-context'

type Props = {
  websites: Website[]
  current: Website | null
  /** From the cookie, so the first paint has the right width. */
  initialCollapsed: boolean
  /** Trial ending, ended or payment late, for the current website's workspace. */
  planNotice?: PlanNotice | null
  children: React.ReactNode
}

export function AppShell({ websites, current, initialCollapsed, planNotice = null, children }: Props) {
  const [collapsed, setCollapsed] = useState(initialCollapsed)
  const pathname = usePathname()
  // The drawer remembers the page it was opened on, so any route change closes it.
  const [openedOn, setOpenedOn] = useState<string | null>(null)
  const mobileOpen = openedOn === pathname
  const setMobileOpen = (open: boolean) => setOpenedOn(open ? pathname : null)

  const router = useRouter()
  const requested = useSearchParams().get('domain')

  // A link with ?domain= (old bookmarks, notification emails) opens that website's
  // data; make it the switcher's choice too so the sidebar and every page agree.
  useEffect(() => {
    if (!requested || requested === current?.id || !websites.some((w) => w.id === requested)) return
    writeCookie(WEBSITE_COOKIE, requested)
    router.refresh()
  }, [requested, current?.id, websites, router])

  const toggle = () =>
    setCollapsed((value) => {
      writeCookie(SIDEBAR_COOKIE, value ? 'expanded' : 'collapsed')
      return !value
    })

  return (
    <WebsiteProvider value={{ websites, current }}>
      <TooltipProvider delayDuration={150}>
        <div data-print-root className="flex h-dvh w-full overflow-hidden bg-muted/40 text-foreground dark:bg-background">
          <aside
            data-print-hide
            className={cn(
              'hidden shrink-0 border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-out lg:block',
              collapsed ? 'w-[72px]' : 'w-64'
            )}
          >
            <SidebarContent collapsed={collapsed} onToggle={toggle} />
          </aside>

          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetContent side="left" className="w-72 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground">
              <SheetTitle className="sr-only">Menu</SheetTitle>
              <SidebarContent collapsed={false} onNavigate={() => setMobileOpen(false)} />
            </SheetContent>
          </Sheet>

          <div className="flex min-w-0 flex-1 flex-col">
            <div data-print-hide className="shrink-0">
              <PlanBanner notice={planNotice} />
            </div>
            <div data-print-hide className="shrink-0">
              <Topbar onOpenMenu={() => setMobileOpen(true)} />
            </div>
            <main className="flex min-h-0 flex-1 flex-col">{children}</main>
          </div>
        </div>
      </TooltipProvider>
    </WebsiteProvider>
  )
}
