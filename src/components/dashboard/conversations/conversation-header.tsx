import Link from 'next/link'
import { ArrowLeft, Globe, MessageCircle } from 'lucide-react'
import { cn } from '@/lib/utils'

type Props = {
  conversation: {
    id: string
    status: string
    assignedToUserId: string | null
    lastActivityAt: Date | null
    createdAt: Date | null
    customer: {
      id: string
      name: string | null
      email: string | null
      phone: string | null
    }
    flowCompletedAt: Date | null
    assignedAgent?: {
      id: string
      fullname: string | null
    } | null
    channel?: 'WIDGET' | 'WHATSAPP'
  }
  /** Ownership buttons, shown on the right. */
  actions?: React.ReactNode
}

const STATUS: Record<string, { label: string; className: string }> = {
  BOT: { label: 'AI assistant', className: 'bg-primary/10 text-primary' },
  WAITING_AGENT: { label: 'Waiting for agent', className: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' },
  LIVE: { label: 'Live', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' },
  CLOSED: { label: 'Closed', className: 'bg-muted text-muted-foreground' },
}

function handledBy(conversation: Props['conversation']): string | null {
  // A room only has an owning agent while LIVE. BOT rooms are handled by the
  // bot and WAITING_AGENT rooms are unassigned, so never display an id there.
  if (conversation.status === 'BOT') return 'AI is replying'
  if (conversation.status === 'WAITING_AGENT') return 'No agent yet'
  if (conversation.status === 'LIVE') return conversation.assignedAgent?.fullname ? `With ${conversation.assignedAgent.fullname}` : 'With an agent'
  return conversation.assignedAgent?.fullname ? `Last handled by ${conversation.assignedAgent.fullname}` : null
}

function initials(name: string): string {
  return name.split(/[\s@]+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?'
}

export function ConversationHeader({ conversation, actions }: Props) {
  const name = conversation.customer.name || conversation.customer.email || conversation.customer.phone || 'Anonymous visitor'
  const status = STATUS[conversation.status] ?? { label: conversation.status, className: 'bg-muted text-muted-foreground' }
  const whatsapp = conversation.channel === 'WHATSAPP'
  const ChannelIcon = whatsapp ? MessageCircle : Globe
  const who = handledBy(conversation)

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-card px-4 py-3">
      <Link href="/conversations" className="-ml-1 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground md:hidden" aria-label="Back to inbox">
        <ArrowLeft className="size-5" />
      </Link>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">{initials(name)}</span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-sm font-semibold">{name}</h2>
          <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', status.className)}>{status.label}</span>
        </div>
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <ChannelIcon className={cn('size-3.5 shrink-0', whatsapp ? 'text-emerald-600 dark:text-emerald-400' : 'text-sky-600 dark:text-sky-400')} aria-hidden />
          <span className="shrink-0">{whatsapp ? 'WhatsApp' : 'Website chat'}</span>
          {who && <span className="truncate">· {who}</span>}
        </p>
      </div>
      {actions && <div className="ml-auto">{actions}</div>}
    </div>
  )
}
