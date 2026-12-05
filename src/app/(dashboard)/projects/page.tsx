import { onGetAllAccountDomains } from '@/actions/settings'
import { onGetRealEstateProjects } from '@/actions/projects'
import { requireDomainAccess } from '@/lib/auth'
import InfoBar from '@/components/infobar'
import { DomainSelector } from '../conversations/domain-selector'
import { ProjectsClient } from './projects-client'

type ProjectsPageProps = {
  searchParams: Promise<{ domain?: string }>
}

export default async function ProjectsPage({ searchParams }: ProjectsPageProps) {
  const sp = await searchParams
  const account = await onGetAllAccountDomains()
  const domains = account?.domains ?? []

  let domainId = typeof sp.domain === 'string' ? sp.domain : ''
  if (!domainId && domains.length > 0) {
    domainId = domains[0].id
  }

  let projects: any[] = []
  let canManage = false
  if (domainId) {
    const access = await requireDomainAccess(domainId)
    canManage = access.membership.role === 'OWNER'
    const res = await onGetRealEstateProjects(domainId)
    if (res?.ok) {
      projects = (res.data as any).projects || []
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
        <ProjectsClient
          key={domainId}
          domainId={domainId}
          canManage={canManage}
          initialProjects={projects}
        />
      </div>
    </>
  )
}
