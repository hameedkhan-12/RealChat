'use server'
import { stopLeadNurture } from '@/server/follow-ups/nurture'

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
  listWhatsAppConfigViews,
  toConfigView,
} from '@/server/communications/whatsapp/whatsapp.service'
import {
  disableWhatsAppNumber,
  saveWhatsAppNumber,
  setDefaultWhatsAppNumber,
} from '@/server/communications/whatsapp/numbers'
import {
  completeEmbeddedSignup,
  retryNumberRegistration,
} from '@/server/communications/whatsapp/embedded-signup'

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
      nurture: await client.leadNurture.findUnique({
        where: { leadId },
        select: { status: true, step: true, nextAt: true, stopReason: true },
      }),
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

/** OWNER-only: the default number. No credential material in the response. */
export const onGetWhatsAppConfig = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    return getWhatsAppConfigView(domainId)
  })
}

/** OWNER-only: every connected number. */
export const onListWhatsAppNumbers = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    return listWhatsAppConfigViews(domainId)
  })
}

/** OWNER-only: connect a number manually (token from Meta Business settings). */
export const onSaveWhatsAppConfig = async (domainId: string, input: WhatsAppConfigInput) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const parsed = WhatsAppConfigSchema.parse(input)
    const saved = await client.$transaction((tx) =>
      saveWhatsAppNumber(tx, {
        domainId,
        phoneNumberId: parsed.phoneNumberId,
        businessAccountId: parsed.businessAccountId ?? null,
        displayPhoneNumber: parsed.displayPhoneNumber ?? null,
        accessTokenCiphertext: encryptSecret(domainId, parsed.accessToken),
        onboardedVia: 'MANUAL',
        isActive: true,
        lastError: null,
      })
    )
    return toConfigView(saved)
  })
}

const MetaId = z.string().trim().regex(/^\d{5,25}$/)
const EmbeddedSignupSchema = z.object({
  code: z.string().trim().min(10).max(2048),
  phoneNumberId: MetaId,
  businessAccountId: MetaId,
  businessId: MetaId.nullable().optional(),
  pin: z.string().regex(/^\d{6}$/).optional(),
})

/** OWNER-only: finish Embedded Signup with the code from Meta's popup. */
export const onCompleteEmbeddedSignup = async (domainId: string, input: z.input<typeof EmbeddedSignupSchema>) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    return completeEmbeddedSignup(domainId, EmbeddedSignupSchema.parse(input))
  })
}

/** OWNER-only: register a number that already has a two-step PIN. */
export const onRetryWhatsAppRegistration = async (domainId: string, configId: string, pin: string) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    await retryNumberRegistration(domainId, z.string().uuid().parse(configId), z.string().regex(/^\d{6}$/).parse(pin))
    return listWhatsAppConfigViews(domainId)
  })
}

export const onSetDefaultWhatsAppNumber = async (domainId: string, configId: string) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    await setDefaultWhatsAppNumber(domainId, z.string().uuid().parse(configId))
    return listWhatsAppConfigViews(domainId)
  })
}

/** OWNER-only: disable one number, or the default number when none given. */
export const onDisableWhatsApp = async (domainId: string, configId?: string) => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const config = await disableWhatsAppNumber(domainId, configId ? z.string().uuid().parse(configId) : undefined)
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

/** Members: stop a lead's automatic follow-ups (the team is handling it, or the customer asked). */
export const onStopLeadFollowUps = async (leadId: string) => {
  return action(async () => {
    const access = await requireResourceAccess('lead', leadId, 'AGENT')
    return { stopped: await stopLeadNurture(access.domainId, leadId, 'manual') }
  })
}
