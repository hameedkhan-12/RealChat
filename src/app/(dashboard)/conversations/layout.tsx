import { Suspense } from 'react'
import { onGetAllAccountDomains } from '@/actions/settings'
import { InboxShell } from '@/components/dashboard/conversations/inbox-shell'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { listChatRooms, toInboxPageData } from '@/server/conversations/inbox'

/**
 * The inbox keeps its list mounted while conversations open beside it: moving
 * between chats re-renders only the right-hand side, never the list.
 */
export default async function InboxLayout({ children }: { children: React.ReactNode }) {
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [])
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  await requireDomainAccess(website.id)
  const page = await listChatRooms({ domainId: website.id })

  return (
    <Suspense>
      {/* Keyed by website so switching sites starts from a clean list. */}
      <InboxShell key={website.id} domainId={website.id} initial={toInboxPageData(page)}>
        {children}
      </InboxShell>
    </Suspense>
  )
}
