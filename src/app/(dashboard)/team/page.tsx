import { onGetAllAccountDomains, onGetDomainMembers } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { TeamClient } from './team-client'

type TeamPageProps = { searchParams: Promise<{ domain?: string }> }

export default async function TeamPage({ searchParams }: TeamPageProps) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const res = await onGetDomainMembers(website.id)
  const members = res?.ok ? ((res.data as any).members ?? []) : []

  return (
    <PageContainer>
      <TeamClient key={website.id} domainId={website.id} initialMembers={members} />
    </PageContainer>
  )
}
