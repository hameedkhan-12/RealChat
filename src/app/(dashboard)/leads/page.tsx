import { onGetAllAccountDomains, onGetLeads } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { LeadsClient } from './leads-client'

type LeadsPageProps = { searchParams: Promise<{ domain?: string }> }

export default async function LeadsPage({ searchParams }: LeadsPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const res = await onGetLeads(website.id)
  const leads = res?.ok ? ((res.data as any).leads ?? []) : []

  return (
    <PageContainer wide>
      <LeadsClient key={website.id} domainId={website.id} initialLeads={leads} />
    </PageContainer>
  )
}
