import { onListReactivationCampaigns } from '@/actions/reactivation'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { CampaignList } from './campaign-list'

export default async function ReactivationPage({ searchParams }: { searchParams: Promise<{ domain?: string }> }) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>
  const res = await onListReactivationCampaigns(website.id)
  return (
    <PageContainer>
      {res.ok ? (
        <CampaignList key={website.id} domainId={website.id} campaigns={res.data} />
      ) : (
        <div className="rounded-xl border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          Only the website&apos;s owners can re-contact old leads.
        </div>
      )}
    </PageContainer>
  )
}
