import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { client } from '@/lib/prisma'
import { RECOMMENDED_KNOWLEDGE_ITEMS } from '@/server/agent/go-live'
import { listKnowledge } from '@/server/knowledge'
import { KnowledgeClient } from './knowledge-client'

type KnowledgePageProps = { searchParams: Promise<{ domain?: string }> }

export default async function KnowledgePage({ searchParams }: KnowledgePageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const { membership } = await requireDomainAccess(website.id)
  const [items, projects] = await Promise.all([
    listKnowledge(website.id),
    client.realEstateProject.findMany({ where: { domainId: website.id }, orderBy: { name: 'asc' }, select: { id: true, name: true, status: true } }),
  ])

  return (
    <PageContainer>
      <KnowledgeClient
        key={website.id}
        domainId={website.id}
        initialItems={items}
        projects={projects}
        canEdit={membership.role === 'OWNER'}
        recommended={RECOMMENDED_KNOWLEDGE_ITEMS}
      />
    </PageContainer>
  )
}
