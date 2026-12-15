import { onGetKnowledgeItems } from '@/actions/knowledge'
import { onGetRealEstateProjects } from '@/actions/projects'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { KnowledgeClient } from './knowledge-client'

type KnowledgePageProps = { searchParams: Promise<{ domain?: string }> }

export default async function KnowledgePage({ searchParams }: KnowledgePageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const [res, projectRes] = await Promise.all([onGetKnowledgeItems(website.id), onGetRealEstateProjects(website.id)])
  const items = res?.ok ? ((res.data as any).items ?? []) : []
  const projects: Array<{ id: string; name: string; status: string }> = projectRes?.ok
    ? ((projectRes.data as any).projects ?? []).map((p: any) => ({ id: p.id, name: p.name, status: p.status }))
    : []

  return (
    <PageContainer>
      <KnowledgeClient key={website.id} domainId={website.id} initialItems={items} projects={projects} />
    </PageContainer>
  )
}
