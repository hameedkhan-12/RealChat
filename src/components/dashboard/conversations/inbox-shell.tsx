'use client'

import { useState } from 'react'
import { useSearchParams, useSelectedLayoutSegment } from 'next/navigation'
import { parseInboxStatus, type InboxPageData } from '@/lib/inbox'
import { cn } from '@/lib/utils'
import { InboxList } from './inbox-list'

/**
 * List on the left, open conversation on the right. Phones show one at a time:
 * the list, or the conversation once one is open.
 */
export function InboxShell({ domainId, initial, children }: { domainId: string; initial: InboxPageData; children: React.ReactNode }) {
  const activeId = useSelectedLayoutSegment()
  const params = useSearchParams()
  // The filter in the address applies when the inbox opens; after that the list owns it.
  const [start] = useState(() => ({ status: parseInboxStatus(params.get('status')), search: (params.get('search') ?? '').slice(0, 200) }))

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside
        aria-label="Inbox"
        className={cn('w-full shrink-0 flex-col border-r bg-card md:flex md:w-[340px] xl:w-[380px]', activeId ? 'hidden' : 'flex')}
      >
        <InboxList domainId={domainId} initial={initial} initialStatus={start.status} initialSearch={start.search} activeId={activeId} />
      </aside>
      <div className={cn('min-w-0 flex-1 flex-col', activeId ? 'flex' : 'hidden md:flex')}>{children}</div>
    </div>
  )
}
