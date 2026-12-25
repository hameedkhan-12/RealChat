'use server'

import { z } from 'zod'
import { action } from '@/lib/action'
import { requireDomainAccess } from '@/lib/auth'
import { dismissUnitMatch, listUnitMatches, sendUnitMatch } from '@/server/unit-matches'

const Id = z.string().uuid()

/** Free units that fit waiting buyers. Agents see their own buyers and unassigned ones. */
export const onListUnitMatches = async (domainId: string, show: 'open' | 'sent' = 'open') => {
  return action(async () => {
    const access = await requireDomainAccess(Id.parse(domainId), 'AGENT')
    return listUnitMatches({
      domainId,
      userId: access.user.id,
      role: access.membership.role,
      show: z.enum(['open', 'sent']).parse(show),
    })
  })
}

export const onSendUnitMatch = async (domainId: string, matchId: string) => {
  return action(async () => {
    const access = await requireDomainAccess(Id.parse(domainId), 'AGENT')
    return sendUnitMatch({ domainId, matchId: Id.parse(matchId), actorUserId: access.user.id, role: access.membership.role })
  })
}

export const onDismissUnitMatch = async (domainId: string, matchId: string) => {
  return action(async () => {
    const access = await requireDomainAccess(Id.parse(domainId), 'AGENT')
    return dismissUnitMatch({ domainId, matchId: Id.parse(matchId), actorUserId: access.user.id, role: access.membership.role })
  })
}
