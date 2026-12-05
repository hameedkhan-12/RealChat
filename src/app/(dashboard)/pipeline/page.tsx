import { onGetAllAccountDomains } from '@/actions/settings'
import { onGetLeadPipeline } from '@/actions/leads'
import InfoBar from '@/components/infobar'
import { DomainSelector } from '../conversations/domain-selector'
import { PipelineClient } from './pipeline-client'

type PipelinePageProps = {
  searchParams: Promise<{ domain?: string }>
}

export default async function PipelinePage({ searchParams }: PipelinePageProps) {
  const sp = await searchParams
  const account = await onGetAllAccountDomains()
  const domains = account?.domains ?? []

  let domainId = typeof sp.domain === 'string' ? sp.domain : ''
  if (!domainId && domains.length > 0) domainId = domains[0].id

  let initial = { stages: [] as any[], total: 0, role: 'AGENT' as 'OWNER' | 'AGENT' }
  if (domainId) {
    const res = await onGetLeadPipeline(domainId)
    if (res?.ok) initial = res.data as any
  }

  return (
    <>
      <InfoBar />
      <div className="overflow-y-auto w-full chat-window flex-1 h-0">
        <div className="px-4 py-3 border-b flex items-center gap-3 bg-muted/50">
          <span className="text-sm font-medium text-muted-foreground">Domain:</span>
          <DomainSelector domains={domains} defaultValue={domainId} />
        </div>
        <PipelineClient domainId={domainId} initial={initial} />
      </div>
    </>
  )
}
