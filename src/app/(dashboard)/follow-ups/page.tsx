import { onGetAllAccountDomains } from '@/actions/settings'
import { onListLeadFollowUps } from '@/actions/leads'
import InfoBar from '@/components/infobar'
import { DomainSelector } from '../conversations/domain-selector'
import { FollowUpsClient } from './follow-ups-client'

type FollowUpsPageProps = {
  searchParams: Promise<{ domain?: string }>
}

export default async function FollowUpsPage({ searchParams }: FollowUpsPageProps) {
  const sp = await searchParams
  const account = await onGetAllAccountDomains()
  const domains = account?.domains ?? []

  let domainId = typeof sp.domain === 'string' ? sp.domain : ''
  if (!domainId && domains.length > 0) domainId = domains[0].id

  let initial: any = { items: [], nextCursor: null, counts: { today: 0, overdue: 0, completed: 0 } }
  if (domainId) {
    const res = await onListLeadFollowUps(domainId, { scope: 'today' })
    if (res?.ok) initial = res.data
  }

  return (
    <>
      <InfoBar />
      <div className="overflow-y-auto w-full chat-window flex-1 h-0">
        <div className="px-4 py-3 border-b flex items-center gap-3 bg-muted/50">
          <span className="text-sm font-medium text-muted-foreground">Domain:</span>
          <DomainSelector domains={domains} defaultValue={domainId} />
        </div>
        <FollowUpsClient domainId={domainId} initial={initial} />
      </div>
    </>
  )
}
