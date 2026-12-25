import { onGetAnalytics } from '@/actions/analytics'
import { onGetAdResults, onGetMetaConversions } from '@/actions/ads'
import { AdResults } from '@/components/analytics/ad-results'
import { settingsSlug } from '@/constants/navigation'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { AnalyticsClient } from './analytics-client'

type AnalyticsPageProps = { searchParams: Promise<{ domain?: string }> }

export default async function AnalyticsPage({ searchParams }: AnalyticsPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const [initial, ads, meta] = await Promise.all([
    onGetAnalytics(website.id),
    onGetAdResults(website.id),
    onGetMetaConversions(website.id),
  ])
  return (
    <PageContainer>
      {ads.ok && (
        <AdResults
          key={`ads-${website.id}`}
          domainId={website.id}
          initial={ads.data}
          metaConnected={Boolean(meta.ok && meta.data?.isActive)}
          settingsHref={`/settings/${settingsSlug(website.name)}?tab=integrations`}
        />
      )}
      <AnalyticsClient key={website.id} domainId={website.id} initial={initial} />
    </PageContainer>
  )
}
