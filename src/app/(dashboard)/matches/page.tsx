import Link from 'next/link'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { UnitMatchesClient } from '@/components/dashboard/matches/unit-matches-client'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { client } from '@/lib/prisma'
import { WHATSAPP_TEMPLATES } from '@/lib/communications'
import { listUnitMatches } from '@/server/unit-matches'

type Props = { searchParams: Promise<{ show?: string; domain?: string }> }

export default async function UnitMatchesPage({ searchParams }: Props) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const access = await requireDomainAccess(website.id)
  const show = sp.show === 'sent' ? 'sent' : 'open'
  const [groups, configs, template] = await Promise.all([
    listUnitMatches({ domainId: website.id, userId: access.user.id, role: access.membership.role, show }),
    client.whatsAppConfig.count({ where: { domainId: website.id, isActive: true } }),
    client.whatsAppTemplate.count({ where: { domainId: website.id, name: WHATSAPP_TEMPLATES.UNIT_MATCH.name, status: 'APPROVED' } }),
  ])

  const tab = (value: 'open' | 'sent', label: string) => (
    <Link
      href={value === 'open' ? '/matches' : '/matches?show=sent'}
      aria-current={show === value ? 'page' : undefined}
      className={`rounded-full border px-3 py-1 text-sm ${show === value ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
    >
      {label}
    </Link>
  )

  return (
    <PageContainer>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {tab('open', 'To send')}
        {tab('sent', 'Sent')}
      </div>
      <UnitMatchesClient
        key={`${website.id}-${show}`}
        domainId={website.id}
        groups={groups}
        show={show}
        whatsapp={configs > 0 && template > 0}
      />
    </PageContainer>
  )
}
