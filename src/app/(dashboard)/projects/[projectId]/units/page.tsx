import { notFound } from 'next/navigation'
import { onGetUnits } from '@/actions/units'
import { PageContainer } from '@/components/shell/page'
import { UnitsClient } from './units-client'

export default async function UnitsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const res = await onGetUnits(projectId)
  if (!res.ok) notFound()
  return (
    <PageContainer>
      <UnitsClient projectId={projectId} initial={JSON.parse(JSON.stringify(res.data))} />
    </PageContainer>
  )
}
