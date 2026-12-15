import { onGetAnalytics } from '@/actions/analytics'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { AnalyticsClient } from './analytics-client'

type AnalyticsPageProps = { searchParams: Promise<{ domain?: string }> }

export default async function AnalyticsPage({ searchParams }: AnalyticsPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const initial = await onGetAnalytics(website.id)
  return (
    <PageContainer>
      <AnalyticsClient key={website.id} domainId={website.id} initial={initial} />
    </PageContainer>
  )
}
