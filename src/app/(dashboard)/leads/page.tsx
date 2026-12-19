import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { parseLeadFilters } from '@/lib/leads-list'
import { client } from '@/lib/prisma'
import { listLeads } from '@/server/leads/list'
import { LeadsClient } from './leads-client'

type LeadsPageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function LeadsPage({ searchParams }: LeadsPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], typeof sp.domain === 'string' ? sp.domain : undefined)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const access = await requireDomainAccess(website.id)
  const filters = parseLeadFilters(sp)
  const [page, members, domain] = await Promise.all([
    listLeads(website.id, access.user.id, filters),
    client.domainMember.findMany({
      where: { domainId: website.id },
      select: { userId: true, user: { select: { fullname: true } } },
      orderBy: { createdAt: 'asc' },
    }),
    client.domain.findUnique({ where: { id: website.id }, select: { timezone: true } }),
  ])

  return (
    <PageContainer wide>
      <LeadsClient
        key={website.id}
        domainId={website.id}
        filters={filters}
        page={page}
        members={members.map((m) => ({ id: m.userId, name: m.user.fullname }))}
        currentUserId={access.user.id}
        canDelete={access.membership.role === 'OWNER'}
        timeZone={domain?.timezone ?? 'UTC'}
      />
    </PageContainer>
  )
}
