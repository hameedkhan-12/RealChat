'use client'
import { MessagesSquare, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NAV_GROUPS, isActive, settingsSlug, type NavItem } from '@/constants/navigation'
import { cn } from '@/lib/utils'
import { useCurrentWebsite } from './website-context'
import { WebsiteSwitcher } from './website-switcher'

function NavLink({ item, href, active, collapsed, onNavigate }: { item: NavItem; href: string; active: boolean; collapsed: boolean; onNavigate?(): void }) {
  const Icon = item.icon
  const link = (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group relative flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring',
        active
          ? 'bg-sidebar-accent text-sidebar-accent-foreground'
          : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
        collapsed && 'justify-center px-0'
      )}
    >
      {active && <span className="absolute inset-y-2 -left-3 w-1 rounded-r-full bg-primary" aria-hidden />}
      <Icon className={cn('size-[18px] shrink-0', active ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground')} aria-hidden />
      {collapsed ? <span className="sr-only">{item.label}</span> : <span className="truncate">{item.label}</span>}
    </Link>
  )
  if (!collapsed) return link
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{item.label}</TooltipContent>
    </Tooltip>
  )
}

type Props = {
  collapsed: boolean
  onToggle?(): void
  /** Closes the mobile drawer after a link is followed. */
  onNavigate?(): void
}

export function SidebarContent({ collapsed, onToggle, onNavigate }: Props) {
  const pathname = usePathname()
  const { current } = useCurrentWebsite()

  return (
    <div className="flex h-full flex-col gap-4 px-3 py-4">
      <div className={cn('flex items-center gap-2 px-1', collapsed ? 'flex-col' : 'justify-between')}>
        <Link href="/dashboard" onClick={onNavigate} className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm">
            <MessagesSquare className="size-[18px]" aria-hidden />
          </span>
          {!collapsed && <span className="text-[15px] font-bold tracking-tight">RealChat</span>}
        </Link>
        {onToggle && (
          <button
            type="button"
            onClick={onToggle}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <PanelLeftOpen className="size-4" aria-hidden /> : <PanelLeftClose className="size-4" aria-hidden />}
          </button>
        )}
      </div>

      <WebsiteSwitcher collapsed={collapsed} />

      <nav aria-label="Main" className="-mx-3 flex-1 overflow-y-auto px-3">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="mb-4 last:mb-0">
            {collapsed ? (
              <div className="mx-2 mb-2 h-px bg-sidebar-border first:hidden" aria-hidden />
            ) : (
              <p className="mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/80">{group.label}</p>
            )}
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const href = item.href === '/settings' && current ? `/settings/${settingsSlug(current.name)}` : item.href
                return (
                  <li key={item.href}>
                    <NavLink item={item} href={href} active={isActive(pathname, item.href)} collapsed={collapsed} onNavigate={onNavigate} />
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </nav>
    </div>
  )
}
