import { onGetRealEstateProjects } from '@/actions/projects'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { ProjectsClient } from './projects-client'

type ProjectsPageProps = { searchParams: Promise<{ domain?: string }> }

export default async function ProjectsPage({ searchParams }: ProjectsPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const [access, res] = await Promise.all([requireDomainAccess(website.id), onGetRealEstateProjects(website.id)])
  const projects = res?.ok ? ((res.data as any).projects ?? []) : []

  return (
    <PageContainer>
      <ProjectsClient key={website.id} domainId={website.id} canManage={access.membership.role === 'OWNER'} initialProjects={projects} />
    </PageContainer>
  )
}
