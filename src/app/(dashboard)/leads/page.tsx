import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { parseLeadFilters } from '@/lib/leads-list'
import { client } from '@/lib/prisma'
import { listLeads } from '@/server/leads/list'
import { listDuplicateGroups } from '@/server/duplicates'
import Link from 'next/link'
import { LeadsClient } from './leads-client'

type LeadsPageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> }

export default async function LeadsPage({ searchParams }: LeadsPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], typeof sp.domain === 'string' ? sp.domain : undefined)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const access = await requireDomainAccess(website.id)
  const filters = parseLeadFilters(sp)
  const owner = access.membership.role === 'OWNER'
  const [page, members, domain, duplicates] = await Promise.all([
    listLeads(website.id, access.user.id, filters),
    client.domainMember.findMany({
      where: { domainId: website.id },
      select: { userId: true, user: { select: { fullname: true } } },
      orderBy: { createdAt: 'asc' },
    }),
    client.domain.findUnique({ where: { id: website.id }, select: { timezone: true } }),
    owner ? listDuplicateGroups(website.id) : Promise.resolve([]),
  ])

  return (
    <PageContainer wide>
      {duplicates.length > 0 && (
        <Link
          href="/leads/duplicates"
          className="mb-3 flex items-center justify-between rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950 hover:bg-amber-100 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-100"
        >
          <span>
            {duplicates.length === 1 ? '1 buyer is' : `${duplicates.length} buyers are`} in your leads more than once.
          </span>
          <span className="font-medium">Review duplicates</span>
        </Link>
      )}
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
