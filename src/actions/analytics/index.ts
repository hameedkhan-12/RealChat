'use server'

import { requireDomainAccess } from '@/lib/auth'
import { action } from '@/lib/action'
import { AnalyticsFilterSchema, type AnalyticsFilter } from '@/lib/validation'
import { getAnalytics } from '@/server/analytics'

/**
 * Attribution and conversion analytics for one company.
 *
 * Reporting policy (also documented on the analytics page):
 * - OWNER only for now. The existing data model already gives agents pipeline
 *   access, but attribution/revenue reporting is a company-level view.
 * - Tenant isolation comes from `requireDomainAccess`; every aggregate query is
 *   additionally constrained by `domainId` in SQL.
 * - Widget visitors never reach this action: they only hold a widget session
 *   token and have no Clerk account.
 */
export const onGetAnalytics = async (
  domainId: string,
  filter: AnalyticsFilter = { preset: 'last30', touch: 'last' }
) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')

    const parsed = AnalyticsFilterSchema.parse(filter)

    return getAnalytics({
      domainId,
      preset: parsed.preset,
      from: parsed.from,
      to: parsed.to,
      touch: parsed.touch,
      campaign: parsed.campaign,
    })
  })
}
