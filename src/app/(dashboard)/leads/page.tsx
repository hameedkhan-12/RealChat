import { onGetLeads, onGetAllAccountDomains } from '@/actions/settings'
import InfoBar from '@/components/infobar'
import { LeadsClient } from './leads-client'
import { DomainSelector } from '../conversations/domain-selector'

type LeadsPageProps = {
  searchParams: Promise<{ domain?: string }>
}

export default async function LeadsPage({
  searchParams,
}: LeadsPageProps) {
  const sp = await searchParams
  const account = await onGetAllAccountDomains()
  const domains = account?.domains ?? []

  // Default to the first domain so leads are visible without a manual param.
  let domainId = typeof sp.domain === 'string' ? sp.domain : ''
  if (!domainId && domains.length > 0) {
    domainId = domains[0].id
  }

  let leads: any[] = []
  if (domainId) {
    const res = await onGetLeads(domainId)
    if (res?.ok) {
      leads = (res.data as any).leads || []
    }
  }

  return (
    <>
      <InfoBar />
      <div className="overflow-y-auto w-full chat-window flex-1 h-0">
        <div className="px-4 py-3 border-b flex items-center gap-3 bg-muted/50">
          <span className="text-sm font-medium text-muted-foreground">Domain:</span>
          <DomainSelector domains={domains} defaultValue={domainId} />
        </div>
        <LeadsClient domainId={domainId} initialLeads={leads} />
      </div>
    </>
  )
}
