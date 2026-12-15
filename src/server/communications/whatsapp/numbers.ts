import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { assertWithinLimit, workspaceIdOf } from '@/server/billing'

export type SaveNumberInput = {
  domainId: string
  phoneNumberId: string
  businessAccountId?: string | null
  businessId?: string | null
  displayPhoneNumber?: string | null
  verifiedName?: string | null
  qualityRating?: string | null
  accessTokenCiphertext: string
  registrationPinCiphertext?: string | null
  onboardedVia: 'MANUAL' | 'EMBEDDED_SIGNUP'
  isActive: boolean
  lastError?: string | null
}

const CONFIG_SELECT = {
  id: true,
  domainId: true,
  phoneNumberId: true,
  businessAccountId: true,
  displayPhoneNumber: true,
  verifiedName: true,
  qualityRating: true,
  onboardedVia: true,
  isDefault: true,
  isActive: true,
  lastError: true,
  lastVerifiedAt: true,
  domain: { select: { workspaceId: true } },
} satisfies Prisma.WhatsAppConfigSelect

/**
 * Creates or updates one number, keyed by Meta's phone number id. A number
 * can belong to one domain only. The first number of a domain becomes its
 * default. Its WHATSAPP channel is kept in step in the same transaction.
 */
export async function saveWhatsAppNumber(tx: Prisma.TransactionClient, input: SaveNumberInput) {
  const existing = await tx.whatsAppConfig.findUnique({
    where: { phoneNumberId: input.phoneNumberId },
    select: { id: true, domainId: true, isActive: true },
  })
  if (existing && existing.domainId !== input.domainId) throw new HttpError(409, 'PHONE_NUMBER_IN_USE')
  // A new active number, or turning an inactive one on, uses up a plan slot.
  if (input.isActive && !existing?.isActive) {
    await assertWithinLimit(await workspaceIdOf(input.domainId, tx), 'whatsappNumbers', { db: tx })
  }
  const hasDefault = await tx.whatsAppConfig.count({
    where: { domainId: input.domainId, isDefault: true, ...(existing ? { id: { not: existing.id } } : {}) },
  })
  const { domainId, ...fields } = input
  const data = { ...fields, lastVerifiedAt: input.isActive ? new Date() : undefined }
  const saved = existing
    ? await tx.whatsAppConfig.update({ where: { id: existing.id }, data, select: CONFIG_SELECT })
    : await tx.whatsAppConfig.create({
        data: { ...data, domainId, isDefault: hasDefault === 0 },
        select: CONFIG_SELECT,
      })
  if (!saved.isDefault && hasDefault === 0) {
    await tx.whatsAppConfig.update({ where: { id: saved.id }, data: { isDefault: true } })
    saved.isDefault = true
  }
  await syncWhatsAppChannel(tx, saved)
  return saved
}

/** Keeps the workspace's WHATSAPP channel for this number in step with it. */
export async function syncWhatsAppChannel(
  tx: Prisma.TransactionClient,
  config: {
    id: string
    domainId: string
    phoneNumberId: string
    displayPhoneNumber: string | null
    verifiedName?: string | null
    isActive: boolean
    domain: { workspaceId: string }
  }
) {
  const data = {
    name: config.verifiedName ?? config.displayPhoneNumber ?? config.phoneNumberId,
    externalId: config.phoneNumberId,
    isActive: config.isActive,
  }
  await tx.channel.upsert({
    where: { whatsAppConfigId: config.id },
    create: {
      ...data,
      workspaceId: config.domain.workspaceId,
      domainId: config.domainId,
      type: 'WHATSAPP',
      whatsAppConfigId: config.id,
    },
    update: data,
  })
}

/** Makes one number the domain's default (exactly one default at a time). */
export async function setDefaultWhatsAppNumber(domainId: string, configId: string) {
  await client.$transaction(async (tx) => {
    const target = await tx.whatsAppConfig.findFirst({ where: { id: configId, domainId }, select: { id: true } })
    if (!target) throw new HttpError(404, 'WHATSAPP_NUMBER_NOT_FOUND')
    await tx.whatsAppConfig.updateMany({ where: { domainId, isDefault: true }, data: { isDefault: false } })
    await tx.whatsAppConfig.update({ where: { id: configId }, data: { isDefault: true } })
  })
}

/** Stops sending and receiving on one number (the default when none given). */
export async function disableWhatsAppNumber(domainId: string, configId?: string) {
  const target = await client.whatsAppConfig.findFirst({
    where: { domainId, ...(configId ? { id: configId } : {}) },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    select: { id: true },
  })
  if (!target) throw new HttpError(404, 'WHATSAPP_NUMBER_NOT_FOUND')
  return client.whatsAppConfig.update({
    where: { id: target.id },
    data: { isActive: false, channel: { update: { isActive: false } } },
    select: CONFIG_SELECT,
  })
}
