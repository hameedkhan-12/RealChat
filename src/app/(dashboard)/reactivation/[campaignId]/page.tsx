import { notFound } from 'next/navigation'
import { onGetReactivationCampaign } from '@/actions/reactivation'
import { PageContainer } from '@/components/shell/page'
import { CampaignDetail } from './campaign-detail'

export default async function CampaignPage({
  params,
  searchParams,
}: {
  params: Promise<{ campaignId: string }>
  searchParams: Promise<{ show?: string }>
}) {
  const { campaignId } = await params
  const { show } = await searchParams
  const res = await onGetReactivationCampaign(campaignId, show)
  if (!res.ok) notFound()
  return (
    <PageContainer>
      <CampaignDetail data={JSON.parse(JSON.stringify(res.data))} filter={show ?? null} />
    </PageContainer>
  )
}
