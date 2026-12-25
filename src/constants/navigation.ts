import {
  BarChart3,
  BookOpen,
  CalendarCheck,
  CalendarClock,
  Building2,
  Code2,
  CreditCard,
  GitBranch,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  ListChecks,
  RotateCcw,
  Settings,
  Target,
  TrendingUp,
  Users,
  type LucideIcon, Sparkles } from 'lucide-react'

export type NavItem = {
  label: string
  /** Path without query. `settings` is resolved to the current website's settings page. */
  href: string
  icon: LucideIcon
  /** Shown in the top bar under the page title. */
  description: string
}

export type NavGroup = { label: string; items: NavItem[] }

/**
 * The dashboard's information architecture: every page lives in exactly one
 * group, named after the job it does. The sidebar, the mobile drawer and the
 * top bar all read from this list, so a page cannot be missing from one of them.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Overview',
    items: [
      { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard, description: 'What needs you today, and how your website chat is doing.' },
      { label: 'Inbox', href: '/conversations', icon: Inbox, description: 'Every visitor conversation, from the widget and WhatsApp.' },
      { label: 'Sales report', href: '/reports', icon: TrendingUp, description: 'What your team and the AI did for sales, compared with the period before.' },
      { label: 'Analytics', href: '/analytics', icon: BarChart3, description: 'Where leads come from and how they convert.' },
    ],
  },
  {
    label: 'Sales',
    items: [
      { label: 'Leads', href: '/leads', icon: Target, description: 'People who left their contact details, and their status.' },
      { label: 'Pipeline', href: '/pipeline', icon: KanbanSquare, description: 'Move leads through the stages of a sale.' },
      { label: 'Follow-ups', href: '/follow-ups', icon: ListChecks, description: 'Calls and messages your team has to make.' },
      { label: 'Unit matches', href: '/matches', icon: Sparkles, description: 'Free units that fit buyers who are still looking. Send them with one click.' },
      { label: 'Appointments', href: '/appointments', icon: CalendarCheck, description: 'Site visits and meetings visitors have booked.' },
      { label: 'Old leads', href: '/reactivation', icon: RotateCcw, description: 'Re-contact old leads on WhatsApp and find out who is still looking.' },
    ],
  },
  {
    label: 'AI and content',
    items: [
      { label: 'Projects', href: '/projects', icon: Building2, description: 'The properties the assistant can talk about.' },
      { label: 'Knowledge', href: '/knowledge', icon: BookOpen, description: 'Answers and documents the assistant learns from.' },
      { label: 'Chat flow', href: '/flow', icon: GitBranch, description: 'The questions the widget asks before a lead is created.' },
    ],
  },
  {
    label: 'Setup',
    items: [
      { label: 'Website settings', href: '/settings', icon: Settings, description: 'AI agent, follow-ups, notifications, WhatsApp and widget options.' },
      { label: 'Availability', href: '/availability', icon: CalendarClock, description: 'When visitors can book visits and reach your team.' },
      { label: 'Install widget', href: '/embed', icon: Code2, description: 'The code to add the chat widget to your website.' },
      { label: 'Team', href: '/team', icon: Users, description: 'Who can see and answer conversations.' },
      { label: 'Plan and billing', href: '/billing', icon: CreditCard, description: 'Your plan, what you have used this month, and upgrades.' },
    ],
  },
]

const DETAIL_PAGES: { prefix: string; title: string; parent: string; suffix?: string }[] = [
  { prefix: '/conversations/', title: 'Conversation', parent: '/conversations' },
  { prefix: '/leads/duplicates', title: 'Duplicate buyers', parent: '/leads' },
  { prefix: '/leads/', title: 'Lead', parent: '/leads' },
  { prefix: '/reactivation/', title: 'Campaign', parent: '/reactivation' },
  { prefix: '/projects/', suffix: '/approvals', title: 'Approvals', parent: '/projects' },
  { prefix: '/projects/', title: 'Units', parent: '/projects' },
]

export type PageMeta = { group: string; title: string; description: string; parent?: { label: string; href: string } }

/** Title, group and description for the top bar, from the current path. */
export function pageMeta(pathname: string): PageMeta {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (pathname === item.href || (item.href === '/settings' && pathname.startsWith('/settings'))) {
        return { group: group.label, title: item.label, description: item.description }
      }
    }
  }
  for (const detail of DETAIL_PAGES) {
    if (pathname.startsWith(detail.prefix) && (!detail.suffix || pathname.endsWith(detail.suffix))) {
      const parent = pageMeta(detail.parent)
      return { group: parent.group, title: detail.title, description: '', parent: { label: parent.title, href: detail.parent } }
    }
  }
  return { group: '', title: 'RealChat', description: '' }
}

/** True when the nav item is the page being shown, or the parent of a detail page. */
export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`)
}

/** Settings pages are addressed by the website's name without its TLD. */
export function settingsSlug(name: string): string {
  return name.split('.')[0]
}
