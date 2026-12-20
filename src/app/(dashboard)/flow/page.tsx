import { FlowBuilderForm } from '@/components/flow/flow-builder-form'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { client } from '@/lib/prisma'
import { listBuilderSteps } from '@/server/flow-builder'

export default async function FlowBuilderPage({ searchParams }: { searchParams: Promise<{ domain?: string }> }) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const { membership } = await requireDomainAccess(website.id)
  const [steps, projects] = await Promise.all([
    listBuilderSteps(website.id),
    // The same projects the widget offers on a project question.
    client.realEstateProject.findMany({
      where: { domainId: website.id, status: 'ACTIVE', isPublic: true },
      orderBy: { name: 'asc' },
      select: { name: true },
      take: 20,
    }),
  ])

  return (
    <PageContainer>
      <FlowBuilderForm
        key={website.id}
        domainId={website.id}
        initialSteps={steps}
        projectNames={projects.map((p) => p.name)}
        canEdit={membership.role === 'OWNER'}
      />
    </PageContainer>
  )
}
