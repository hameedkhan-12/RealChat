'use server'

import { z } from 'zod'
import { requireDomainAccess } from '@/lib/auth'
import { action } from '@/lib/action'
import { AnalyticsPresetSchema } from '@/lib/validation'
import { getSalesReport } from '@/server/reports/sales'

const ReportFilter = z.object({
  preset: AnalyticsPresetSchema.default('last30'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})
export type ReportFilter = z.input<typeof ReportFilter>

/** The owner's sales report. Company-level numbers, so owners only. */
export const onGetSalesReport = async (domainId: string, filter: ReportFilter = {}) =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const f = ReportFilter.parse(filter)
    return getSalesReport({ domainId, preset: f.preset, from: f.from, to: f.to })
  })
