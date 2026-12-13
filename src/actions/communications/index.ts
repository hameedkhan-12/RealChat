'use server'

import { z } from 'zod'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { action } from '@/lib/action'
import { requireDomainAccess, requireResourceAccess } from '@/lib/auth'
import { HttpError } from '@/lib/errors'
import { encryptSecret } from '@/lib/secret-box'
import {
  listLeadDeliveries,
  retryFailedDelivery,
} from '@/server/communications/communication.service'
import {
  getWhatsAppConfigView,
  toConfigView,
} from '@/server/communications/whatsapp/whatsapp.service'

const EmailList = z.array(z.string().trim().email().max(320)).max(20)
const PhoneList = z.array(z.string().trim().regex(/^\+?[0-9()\s.-]{7,25}$/)).max(20)

const NotificationSettingsSchema = z.object({
  notificationEmails: EmailList,
  whatsappLeadRecipients: PhoneList,
  notifyNewLeadEmail: z.boolean(),
  notifyNewLeadWhatsApp: z.boolean(),
  notifyLeadAssigned: z.boolean(),
  notifyFollowUpReminders: z.boolean(),
  sendVisitorConfirmation: z.boolean(),
})

export type NotificationSettingsInput = z.infer<typeof NotificationSettingsSchema>

const WhatsAppConfigSchema = z.object({
  phoneNumberId: z.string().trim().regex(/^[0-9]{6,25}$/),
  businessAccountId: z.string().trim().regex(/^[0-9]{6,25}$/).nullable().optional(),
  displayPhoneNumber: z.string().trim().max(40).nullable().optional(),
  accessToken: z.string().trim().min(20).max(2048),
})

export type WhatsAppConfigInput = z.infer<typeof WhatsAppConfigSchema>

/** Agent-visible communication history for one lead. */
export const onGetLeadCommunications = async (leadId: string) => {
  return action(async () => {
    const access = await requireResourceAccess('lead', leadId, 'AGENT')
    const lead = await client.lead.findFirst({
      where: { id: leadId, domainId: access.domainId },
      select: { id: true },
    })
    if (!lead) throw new HttpError(404, 'LEAD_NOT_FOUND')
    return {
      deliveries: await listLeadDeliveries(access.domainId, leadId),
      whatsapp: await getWhatsAppConfigView(access.domainId),
    }
  })
}

/** Retry a failed delivery. Does not resend anything that was already accepted. */
export const onRetryCommunicationDelivery = async (deliveryId: string) => {
  return action(async () => {
    const delivery = await client.communicationDelivery.findUnique({
      where: { id: deliveryId },
      select: { domainId: true },
    })
    if (!delivery) throw new HttpError(404, 'DELIVERY_NOT_FOUND')
    await requireDomainAccess(delivery.domainId, 'AGENT')
    const retried = await retryFailedDelivery({ id: deliveryId, domainId: delivery.domainId })
    return { retried }
  })
}

/** OWNER-only: no credential material in the response. */
export const onGetWhatsAppConfig = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const config = await client.whatsAppConfig.findUnique({ where: { domainId } })
    return config ? toConfigView(config) : null
  })
}

export const onSaveWhatsAppConfig = async (domainId: string, input: WhatsAppConfigInput) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const parsed = WhatsAppConfigSchema.parse(input)
    const ciphertext = encryptSecret(domainId, parsed.accessToken)
    const config = await client.$transaction(async (tx) => {
      const saved = await tx.whatsAppConfig.upsert({
      where: { domainId },
      create: {
        domainId,
        phoneNumberId: parsed.phoneNumberId,
        businessAccountId: parsed.businessAccountId ?? null,
        displayPhoneNumber: parsed.displayPhoneNumber ?? null,
        accessTokenCiphertext: ciphertext,
        isActive: true,
      },
      update: {
        phoneNumberId: parsed.phoneNumberId,
        businessAccountId: parsed.businessAccountId ?? null,
        displayPhoneNumber: parsed.displayPhoneNumber ?? null,
        accessTokenCiphertext: ciphertext,
        isActive: true,
      },
      select: {
        id: true,
        domainId: true,
        phoneNumberId: true,
        businessAccountId: true,
        displayPhoneNumber: true,
        isActive: true,
        lastVerifiedAt: true,
        domain: { select: { workspaceId: true } },
      },
      })
      await syncWhatsAppChannel(tx, saved)
      return saved
    })
    return toConfigView(config)
  })
}

/** Keeps the workspace's WHATSAPP channel in step with the domain's config. */
async function syncWhatsAppChannel(tx: Prisma.TransactionClient, config: {
  id: string
  domainId: string
  phoneNumberId: string
  displayPhoneNumber: string | null
  isActive: boolean
  domain: { workspaceId: string }
}) {
  const data = {
    name: config.displayPhoneNumber ?? config.phoneNumberId,
    externalId: config.phoneNumberId,
    isActive: config.isActive,
    whatsAppConfigId: config.id,
  }
  await tx.channel.upsert({
    where: { domainId_type: { domainId: config.domainId, type: 'WHATSAPP' } },
    create: { ...data, workspaceId: config.domain.workspaceId, domainId: config.domainId, type: 'WHATSAPP' },
    update: data,
  })
}

export const onDisableWhatsApp = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const config = await client.whatsAppConfig.update({
      where: { domainId },
      data: { isActive: false, channel: { update: { isActive: false } } },
      select: {
        domainId: true,
        phoneNumberId: true,
        businessAccountId: true,
        displayPhoneNumber: true,
        isActive: true,
        lastVerifiedAt: true,
      },
    })
    return toConfigView(config)
  })
}

export const onUpdateNotificationSettings = async (
  domainId: string,
  input: NotificationSettingsInput
) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const parsed = NotificationSettingsSchema.parse(input)
    // De-duplicate after validation so a repeated address cannot produce two
    // notifications for the same event.
    const domain = await client.domain.update({
      where: { id: domainId },
      data: {
        notificationEmails: [...new Set(parsed.notificationEmails)],
        whatsappLeadRecipients: [...new Set(parsed.whatsappLeadRecipients.map((v) => v.replace(/\D/g, '')))],
        notifyNewLeadEmail: parsed.notifyNewLeadEmail,
        notifyNewLeadWhatsApp: parsed.notifyNewLeadWhatsApp,
        notifyLeadAssigned: parsed.notifyLeadAssigned,
        notifyFollowUpReminders: parsed.notifyFollowUpReminders,
        sendVisitorConfirmation: parsed.sendVisitorConfirmation,
      },
      select: {
        notificationEmails: true,
        whatsappLeadRecipients: true,
        notifyNewLeadEmail: true,
        notifyNewLeadWhatsApp: true,
        notifyLeadAssigned: true,
        notifyFollowUpReminders: true,
        sendVisitorConfirmation: true,
      },
    })
    return domain
  })
}
