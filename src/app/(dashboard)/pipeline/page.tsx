import { onGetLeadPipeline } from '@/actions/leads'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { PipelineClient } from './pipeline-client'

type PipelinePageProps = { searchParams: Promise<{ domain?: string }> }

export default async function PipelinePage({ searchParams }: PipelinePageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  let initial = { stages: [] as any[], total: 0, role: 'AGENT' as 'OWNER' | 'AGENT' }
  const res = await onGetLeadPipeline(website.id)
  if (res?.ok) initial = res.data as any

  return (
    <PageContainer wide>
      <PipelineClient key={website.id} domainId={website.id} initial={initial} />
    </PageContainer>
  )
}
