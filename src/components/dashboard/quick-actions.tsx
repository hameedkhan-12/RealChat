import Link from 'next/link'
import type { IconType } from 'react-icons'
import { FiClock, FiCode, FiColumns, FiMessageSquare, FiTarget, FiCheckSquare } from 'react-icons/fi'
import { Panel } from './panel'
import { TONES, type Tone } from './stat-card'
import { cn } from '@/lib/utils'

const ACTIONS: { label: string; href: string; icon: IconType; tone: Tone }[] = [
  { label: 'Conversations', href: '/conversations', icon: FiMessageSquare, tone: 'blue' },
  { label: 'Leads', href: '/leads', icon: FiTarget, tone: 'violet' },
  { label: 'Pipeline', href: '/pipeline', icon: FiColumns, tone: 'green' },
  { label: 'Follow-ups', href: '/follow-ups', icon: FiCheckSquare, tone: 'amber' },
  { label: 'Availability', href: '/availability', icon: FiClock, tone: 'rose' },
  { label: 'Embed widget', href: '/embed', icon: FiCode, tone: 'neutral' },
]

export function QuickActions() {
  return (
    <Panel title="Quick actions">
      <div className="grid grid-cols-2 gap-2.5">
        {ACTIONS.map(({ label, href, icon: Icon, tone }) => (
          <Link
            key={href}
            href={href}
            className="group flex items-center gap-2.5 rounded-xl border p-2.5 text-sm font-medium transition-all hover:-translate-y-0.5 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', TONES[tone])}>
              <Icon className="h-4 w-4" aria-hidden />
            </span>
            <span className="truncate">{label}</span>
          </Link>
        ))}
      </div>
    </Panel>
  )
}
