import { onGetAllAccountDomains } from '@/actions/settings'
import { onGetAnalytics } from '@/actions/analytics'
import InfoBar from '@/components/infobar'
import { DomainSelector } from '../conversations/domain-selector'
import { AnalyticsClient } from './analytics-client'

type AnalyticsPageProps = {
  searchParams: Promise<{ domain?: string }>
}

export default async function AnalyticsPage({ searchParams }: AnalyticsPageProps) {
  const sp = await searchParams
  const account = await onGetAllAccountDomains()
  const domains = account?.domains ?? []

  let domainId = typeof sp.domain === 'string' ? sp.domain : ''
  if (!domainId && domains.length > 0) domainId = domains[0].id

  const initial = domainId ? await onGetAnalytics(domainId) : null

  return (
    <>
      <InfoBar />
      <div className="overflow-y-auto w-full chat-window flex-1 h-0">
        <div className="px-4 py-3 border-b flex items-center gap-3 bg-muted/50">
          <span className="text-sm font-medium text-muted-foreground">Domain:</span>
          <DomainSelector
            domains={domains}
            defaultValue={domainId}
          />
        </div>
        <AnalyticsClient
          domainId={domainId}
          initial={initial}
        />
      </div>
    </>
  )
}
