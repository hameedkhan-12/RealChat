'use server'

import { z } from 'zod'
import { client } from '@/lib/prisma'
import { requireDomainAccess } from '@/lib/auth'
import { action } from '@/lib/action'
import { assertFeature, workspaceIdOf } from '@/server/billing'
import { WHATSAPP_TEMPLATES } from '@/lib/communications'

const DomainId = z.string().uuid()

const FollowUpSettingsSchema = z.object({
  followUpsEnabled: z.boolean(),
  /** Days after the lead was captured, ascending, 1 to 5 of them. */
  followUpDays: z
    .array(z.number().min(0.5).max(60))
    .min(1)
    .max(5)
    .refine((d) => d.every((v, i) => i === 0 || v > d[i - 1]), 'DAYS_MUST_INCREASE'),
  visitWhatsAppEnabled: z.boolean(),
  dailyDigestEnabled: z.boolean(),
  weeklyReportEnabled: z.boolean().optional(),
  repeatBuyerSameAgent: z.boolean().optional(),
})
export type FollowUpSettingsInput = z.infer<typeof FollowUpSettingsSchema>

/** The approved Meta templates these messages use on WhatsApp, with suggested text. */
const CUSTOMER_TEMPLATES = [
  {
    name: WHATSAPP_TEMPLATES.LEAD_NURTURE.name,
    category: 'Marketing',
    use: 'Lead follow-ups',
    body: 'Hi {{1}}, thanks for your interest in {{2}}. Would you like the latest prices and payment plan, or a site visit? Reply here and {{3}} will help you.',
  },
  {
    name: WHATSAPP_TEMPLATES.VISIT_REMINDER.name,
    category: 'Utility',
    use: 'Visit reminders',
    body: 'Hi {{1}}, a reminder of your visit with {{2}} on {{3}}. Reply here if you need to change the time.',
  },
  {
    name: WHATSAPP_TEMPLATES.VISIT_FOLLOW_UP.name,
    category: 'Utility',
    use: 'After-visit message',
    body: 'Hi {{1}}, thank you for visiting {{2}}. Any questions about units or the payment plan? Reply here. If you could not make it, reply and we will find a new time.',
  },
  {
    name: WHATSAPP_TEMPLATES.UNIT_MATCH.name,
    category: 'Marketing',
    use: 'Unit matches',
    body: 'Hi {{1}}, good news: {{2}} is now available at {{3}} and fits what you were looking for. Reply here for the payment plan or to book a visit. {{4}}',
  },
] as const

export type FollowUpOverview = FollowUpSettingsInput & {
  whatsappConnected: boolean
  hasNotificationEmails: boolean
  templates: { name: string; category: string; use: string; body: string; status: string | null }[]
  active: number
}

export const onGetFollowUpSettings = async (domainId: string) =>
  action(async (): Promise<FollowUpOverview> => {
    const id = DomainId.parse(domainId)
    await requireDomainAccess(id, 'AGENT')
    const [bot, domain, configs, templates, active] = await Promise.all([
      client.chatBot.findUnique({
        where: { domainId: id },
        select: { followUpsEnabled: true, followUpDelaysHours: true, visitWhatsAppEnabled: true, dailyDigestEnabled: true, weeklyReportEnabled: true, repeatBuyerSameAgent: true },
      }),
      client.domain.findUniqueOrThrow({ where: { id }, select: { notificationEmails: true } }),
      client.whatsAppConfig.count({ where: { domainId: id, isActive: true } }),
      client.whatsAppTemplate.findMany({
        where: { domainId: id, name: { in: CUSTOMER_TEMPLATES.map((t) => t.name) } },
        select: { name: true, status: true },
      }),
      client.leadNurture.count({ where: { domainId: id, status: 'ACTIVE' } }),
    ])
    const statusOf = (name: string) => {
      const found = templates.filter((t) => t.name === name)
      return found.find((t) => t.status === 'APPROVED')?.status ?? found[0]?.status ?? null
    }
    return {
      followUpsEnabled: bot?.followUpsEnabled ?? false,
      followUpDays: (bot?.followUpDelaysHours ?? [24, 72, 168]).map((h) => Math.round((h / 24) * 10) / 10),
      visitWhatsAppEnabled: bot?.visitWhatsAppEnabled ?? true,
      dailyDigestEnabled: bot?.dailyDigestEnabled ?? true,
      weeklyReportEnabled: bot?.weeklyReportEnabled ?? true,
      repeatBuyerSameAgent: bot?.repeatBuyerSameAgent ?? true,
      whatsappConnected: configs > 0,
      hasNotificationEmails: domain.notificationEmails.length > 0,
      templates: CUSTOMER_TEMPLATES.map((t) => ({ ...t, status: statusOf(t.name) })),
      active,
    }
  })

/** OWNER: customer follow-ups, visit messages on WhatsApp, and the daily and weekly summaries. */
export const onUpdateFollowUpSettings = async (domainId: string, input: FollowUpSettingsInput) =>
  action(async () => {
    const id = DomainId.parse(domainId)
    await requireDomainAccess(id, 'OWNER')
    const data = FollowUpSettingsSchema.parse(input)
    if (data.followUpsEnabled || data.visitWhatsAppEnabled) await assertFeature(await workspaceIdOf(id), 'followUps')
    const values = {
      followUpsEnabled: data.followUpsEnabled,
      followUpDelaysHours: data.followUpDays.map((d) => Math.round(d * 24)),
      visitWhatsAppEnabled: data.visitWhatsAppEnabled,
      dailyDigestEnabled: data.dailyDigestEnabled,
      ...(data.weeklyReportEnabled === undefined ? {} : { weeklyReportEnabled: data.weeklyReportEnabled }),
      ...(data.repeatBuyerSameAgent === undefined ? {} : { repeatBuyerSameAgent: data.repeatBuyerSameAgent }),
    }
    await client.chatBot.upsert({ where: { domainId: id }, create: { domainId: id, ...values }, update: values })
    return { saved: true }
  })
