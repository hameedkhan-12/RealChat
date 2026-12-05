import { onGetLeads } from '@/actions/settings'
import { onGetKnowledgeItems, onUpsertKnowledgeItem, onDeleteKnowledgeItem } from '@/actions/knowledge'
import { onGetRealEstateProjects } from '@/actions/projects'
import { onGetAllAccountDomains } from '@/actions/settings'
import InfoBar from '@/components/infobar'
import { KnowledgeClient } from './knowledge-client'

type KnowledgePageProps = {
  searchParams: Promise<{ domain?: string }>
}

export default async function KnowledgePage({
  searchParams,
}: KnowledgePageProps) {
  const sp = await searchParams
  let domainId = typeof sp.domain === 'string' ? sp.domain : ''

  const account = await onGetAllAccountDomains()
  const domains = account?.domains ?? []

  // Auto-select the user's first domain when none is specified
  if (!domainId && domains.length > 0) {
    domainId = domains[0].id
  }

  let items: any[] = []
  let projects: Array<{ id: string; name: string; status: string }> = []
  if (domainId) {
    const [res, projectRes] = await Promise.all([
      onGetKnowledgeItems(domainId),
      onGetRealEstateProjects(domainId),
    ])
    if (res?.ok) {
      items = (res.data as any).items || []
    }
    if (projectRes?.ok) {
      projects = ((projectRes.data as any).projects || []).map((p: any) => ({
        id: p.id,
        name: p.name,
        status: p.status,
      }))
    }
  }

  return (
    <>
      <InfoBar />
      <div className="overflow-y-auto w-full chat-window flex-1 h-0">
        <KnowledgeClient
          key={domainId}
          domainId={domainId}
          domains={domains}
          initialItems={items}
          projects={projects}
        />
      </div>
    </>
  )
}
