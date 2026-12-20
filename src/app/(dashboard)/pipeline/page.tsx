import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { parseLeadFilters } from '@/lib/leads-list'
import { client } from '@/lib/prisma'
import { loadPipeline } from '@/server/leads/list'
import { PipelineClient } from './pipeline-client'

type PipelinePageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function PipelinePage({ searchParams }: PipelinePageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], typeof sp.domain === 'string' ? sp.domain : undefined)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const { user, membership } = await requireDomainAccess(website.id)
  // The board has its own columns, so a stage in the address is ignored here.
  const filters = { ...parseLeadFilters(sp), stage: null, sort: 'activity' as const }
  const [board, members, domain] = await Promise.all([
    loadPipeline(website.id, user.id, filters),
    client.domainMember.findMany({ where: { domainId: website.id }, select: { userId: true, user: { select: { fullname: true } } }, orderBy: { createdAt: 'asc' } }),
    client.domain.findUnique({ where: { id: website.id }, select: { timezone: true } }),
  ])

  return (
    <PageContainer wide>
      <PipelineClient
        key={website.id}
        domainId={website.id}
        filters={filters}
        board={board}
        members={members.map((m) => ({ id: m.userId, name: m.user.fullname }))}
        role={membership.role}
        timeZone={domain?.timezone || 'UTC'}
        nowIso={new Date().toISOString()}
      />
    </PageContainer>
  )
}
