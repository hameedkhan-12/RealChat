'use server'

import { z } from 'zod'
import { action } from '@/lib/action'
import { requireResourceAccess } from '@/lib/auth'
import type { ApprovalInput } from '@/lib/project-approvals'
import { createApproval, deleteApproval, listApprovals, setProjectPage, updateApproval } from '@/server/project-approvals'

const Id = z.string().uuid()

/** Any member may read them: agents send them to buyers. */
export const onGetProjectApprovals = async (projectId: string) =>
  action(async () => {
    const { domainId, membership } = await requireResourceAccess('project', Id.parse(projectId), 'AGENT')
    return { ...(await listApprovals(domainId, projectId)), canManage: membership.role === 'OWNER' }
  })

/** OWNER: what the company claims about a project's legal status. */
export const onCreateProjectApproval = async (projectId: string, input: ApprovalInput) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('project', Id.parse(projectId), 'OWNER')
    return createApproval(domainId, projectId, input)
  })

export const onUpdateProjectApproval = async (approvalId: string, input: ApprovalInput) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('projectApproval', Id.parse(approvalId), 'OWNER')
    return updateApproval(domainId, approvalId, input)
  })

export const onDeleteProjectApproval = async (approvalId: string) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('projectApproval', Id.parse(approvalId), 'OWNER')
    await deleteApproval(domainId, approvalId)
    return { deleted: true }
  })

export const onSetProjectPage = async (projectId: string, enabled: boolean) =>
  action(async () => {
    const { domainId } = await requireResourceAccess('project', Id.parse(projectId), 'OWNER')
    return { pageUrl: await setProjectPage(domainId, projectId, z.boolean().parse(enabled)) }
  })
