'use server'

import { z } from 'zod'
import { action } from '@/lib/action'
import { requireDomainAccess, requireResourceAccess } from '@/lib/auth'
import { findLeadDuplicates, listDuplicateGroups, mergeLeads } from '@/server/duplicates'

const Id = z.string().uuid()

/** Anyone on the website: other leads that look like this lead's buyer. */
export const onGetLeadDuplicates = async (leadId: string) => {
  return action(async () => {
    const access = await requireResourceAccess('lead', Id.parse(leadId), 'AGENT')
    const matches = await findLeadDuplicates(access.domainId, leadId)
    return { matches, canMerge: access.membership.role === 'OWNER' }
  })
}

/** OWNER: every set of leads that look like one buyer. */
export const onListDuplicateGroups = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    return listDuplicateGroups(domainId)
  })
}

/** OWNER: fold `mergeLeadId` into `keepLeadId`. */
export const onMergeLeads = async (keepLeadId: string, mergeLeadId: string) => {
  return action(async () => {
    const access = await requireResourceAccess('lead', Id.parse(keepLeadId), 'OWNER')
    return mergeLeads({
      domainId: access.domainId,
      keepLeadId,
      mergeLeadId: Id.parse(mergeLeadId),
      actorUserId: access.user.id,
    })
  })
}
