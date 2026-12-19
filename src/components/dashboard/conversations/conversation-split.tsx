'use client'

import { useState } from 'react'
import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Chat beside the lead panel. On narrower screens the panel slides over the
 * chat from a button, so the conversation keeps its width.
 */
export function ConversationSplit({ chat, panel }: { chat: React.ReactNode; panel: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-background">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{chat}</div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="lead-panel"
        className={cn(
          'absolute top-1/2 z-20 inline-flex -translate-y-1/2 flex-col items-center gap-1.5 rounded-l-lg border border-r-0 bg-card px-1.5 py-3 text-xs font-medium shadow-sm transition-[right] hover:bg-muted xl:hidden',
          open ? 'right-[320px]' : 'right-0'
        )}
      >
        {open ? <PanelRightClose className="size-3.5" aria-hidden /> : <PanelRightOpen className="size-3.5" aria-hidden />}
        <span className="[writing-mode:vertical-rl]">{open ? 'Hide lead' : 'Lead'}</span>
      </button>
      <aside
        id="lead-panel"
        aria-label="Lead"
        className={cn(
          'w-[320px] shrink-0 flex-col border-l xl:static xl:flex xl:shadow-none',
          open ? 'absolute inset-y-0 right-0 z-10 flex shadow-xl' : 'hidden'
        )}
      >
        {panel}
      </aside>
    </div>
  )
}
