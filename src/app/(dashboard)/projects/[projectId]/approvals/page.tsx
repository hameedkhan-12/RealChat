import { notFound } from 'next/navigation'
import { onGetProjectApprovals } from '@/actions/project-approvals'
import { PageContainer } from '@/components/shell/page'
import { ApprovalsClient } from './approvals-client'

export default async function ApprovalsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const res = await onGetProjectApprovals(projectId)
  if (!res.ok) notFound()
  return (
    <PageContainer>
      <ApprovalsClient projectId={projectId} initial={res.data} />
    </PageContainer>
  )
}
