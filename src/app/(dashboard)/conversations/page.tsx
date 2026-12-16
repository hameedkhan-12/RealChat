import { onGetAllAccountDomains } from '@/actions/settings'
import { InboxList } from '@/components/dashboard/conversations/inbox-list'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { parseInboxStatus } from '@/lib/inbox'
import { listChatRooms, toInboxPageData } from '@/server/conversations/inbox'

export default async function ConversationsPage({
  searchParams,
}: {
  searchParams: Promise<{ domain?: string; status?: string; search?: string }>
}) {
  const sp = await searchParams
  const status = parseInboxStatus(sp.status)
  const search = typeof sp.search === 'string' ? sp.search.trim().slice(0, 200) : ''

  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  await requireDomainAccess(website.id)
  const page = await listChatRooms({ domainId: website.id, status, search: search || undefined })

  return (
    <PageContainer>
      {/* Keyed by website so switching sites starts from a clean list. */}
      <InboxList key={website.id} domainId={website.id} initial={toInboxPageData(page)} initialStatus={status} initialSearch={search} />
    </PageContainer>
  )
}
