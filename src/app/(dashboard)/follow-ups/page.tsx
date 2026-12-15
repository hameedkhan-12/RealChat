import { onListLeadFollowUps } from '@/actions/leads'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { FollowUpsClient } from './follow-ups-client'

type FollowUpsPageProps = { searchParams: Promise<{ domain?: string }> }

export default async function FollowUpsPage({ searchParams }: FollowUpsPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  let initial: any = { items: [], nextCursor: null, counts: { today: 0, overdue: 0, completed: 0 } }
  const res = await onListLeadFollowUps(website.id, { scope: 'today' })
  if (res?.ok) initial = res.data

  return (
    <PageContainer>
      <FollowUpsClient key={website.id} domainId={website.id} initial={initial} />
    </PageContainer>
  )
}
