'use client'
import { Check, ChevronsUpDown, Plus } from 'lucide-react'
import { usePathname, useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { settingsSlug } from '@/constants/navigation'
import { cn } from '@/lib/utils'
import { WEBSITE_COOKIE, confirmDiscardUnsaved, writeCookie } from '@/lib/website-cookie'
import { AddWebsiteDialog } from './add-website-dialog'
import { WebsiteAvatar } from './website-avatar'
import { useCurrentWebsite, type Website } from './website-context'

/** Where to land after switching: detail pages belong to the old website, so go to their list. */
function targetPath(pathname: string, website: Website): string {
  if (pathname.startsWith('/settings')) return `/settings/${settingsSlug(website.name)}`
  const [, section, detail] = pathname.split('/')
  return detail ? `/${section}` : pathname
}

export function WebsiteSwitcher({ collapsed }: { collapsed: boolean }) {
  const { websites, current } = useCurrentWebsite()
  const router = useRouter()
  const pathname = usePathname()
  const [adding, setAdding] = useState(false)
  const [pending, startTransition] = useTransition()

  const choose = (website: Website) => {
    if (website.id === current?.id || !confirmDiscardUnsaved()) return
    writeCookie(WEBSITE_COOKIE, website.id)
    // Drop any ?domain= so the new choice applies, then re-render server data.
    startTransition(() => {
      router.replace(targetPath(pathname, website))
      router.refresh()
    })
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          className={cn(
            'flex w-full items-center gap-3 rounded-xl border border-sidebar-border bg-background/60 p-2 text-left shadow-xs transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring',
            collapsed && 'justify-center border-transparent bg-transparent p-1 shadow-none',
            pending && 'opacity-60'
          )}
          aria-label="Switch website"
        >
          {current ? (
            <WebsiteAvatar name={current.name} icon={current.icon} />
          ) : (
            <span className="flex size-8 items-center justify-center rounded-lg border border-dashed text-muted-foreground">
              <Plus className="size-4" aria-hidden />
            </span>
          )}
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Website</span>
                <span className="block truncate text-sm font-semibold">{current?.name ?? 'Add your website'}</span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side={collapsed ? 'right' : 'bottom'} className="w-64">
          <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">Your websites</DropdownMenuLabel>
          {websites.map((website) => (
            <DropdownMenuItem key={website.id} onSelect={() => choose(website)} className="gap-2">
              <WebsiteAvatar name={website.name} icon={website.icon} className="size-6 rounded-md text-xs" />
              <span className="flex-1 truncate">{website.name}</span>
              {website.id === current?.id && <Check className="size-4 text-primary" aria-label="Current" />}
            </DropdownMenuItem>
          ))}
          {websites.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => setAdding(true)} className="gap-2">
            <span className="flex size-6 items-center justify-center rounded-md border border-dashed">
              <Plus className="size-3.5" aria-hidden />
            </span>
            Add a website
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AddWebsiteDialog open={adding} onOpenChange={setAdding} />
    </>
  )
}
