'use server'

import { action, type ActionResult } from '@/lib/action'
import { requireResourceAccess } from '@/lib/auth'
import { PaymentPlanInputSchema, type PaymentPlanInput } from '@/lib/payment-plans'
import {
  createPaymentPlan,
  getPaymentPlanPanel,
  listPaymentPlans,
  revokePaymentPlan,
  type PaymentPlanSummary,
} from '@/server/payment-plans'

export const onListPaymentPlans = async (leadId: string): Promise<ActionResult<PaymentPlanSummary[]>> =>
  action(async () => {
    const access = await requireResourceAccess('lead', leadId)
    return listPaymentPlans(access.domainId, leadId)
  })

export const onGetPaymentPlanPanel = async (customerId: string) =>
  action(async () => {
    const access = await requireResourceAccess('customer', customerId)
    return getPaymentPlanPanel(access.domainId, customerId)
  })

export const onCreatePaymentPlan = async (
  leadId: string,
  input: PaymentPlanInput
): Promise<ActionResult<PaymentPlanSummary>> =>
  action(async () => {
    const access = await requireResourceAccess('lead', leadId)
    const data = PaymentPlanInputSchema.parse(input)
    return createPaymentPlan({ domainId: access.domainId, leadId, userId: access.user.id, data })
  })

export const onRevokePaymentPlan = async (planId: string): Promise<ActionResult<{ id: string }>> =>
  action(async () => {
    const access = await requireResourceAccess('paymentPlan', planId)
    await revokePaymentPlan({ domainId: access.domainId, planId, userId: access.user.id })
    return { id: planId }
  })
