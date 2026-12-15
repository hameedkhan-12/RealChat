import { FlowBuilderForm } from '@/components/flow/flow-builder-form'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'

export default async function FlowBuilderPage({ searchParams }: { searchParams: Promise<{ domain?: string }> }) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  return <PageContainer>{website ? <FlowBuilderForm key={website.id} domainId={website.id} /> : <NoWebsite />}</PageContainer>
}
