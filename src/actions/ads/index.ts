'use server'

import { z } from 'zod'
import { client } from '@/lib/prisma'
import { action } from '@/lib/action'
import { requireDomainAccess } from '@/lib/auth'
import { HttpError } from '@/lib/errors'
import { encryptSecret } from '@/lib/secret-box'
import { getAdResults, sendMetaTestEvent } from '@/server/meta-conversions'

const Id = z.string().uuid()
const PixelId = z.string().trim().regex(/^\d{5,20}$/, 'META_PIXEL_INVALID')
const TestCode = z.string().trim().regex(/^[A-Za-z0-9_-]{3,40}$/, 'META_TEST_CODE_INVALID')

/** OWNER: ad results per campaign, all time. */
export const onGetAdResults = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    return getAdResults(domainId)
  })
}

/** OWNER: what was spent on a campaign, in whole rupees. 0 clears it. */
export const onSaveCampaignSpend = async (domainId: string, campaign: string, amount: number) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const name = z.string().trim().min(1).max(200).parse(campaign)
    const rupees = z.number().int().min(0).max(100_000_000_000).parse(amount)
    if (rupees === 0) {
      await client.campaignSpend.deleteMany({ where: { domainId, campaign: name } })
    } else {
      await client.campaignSpend.upsert({
        where: { domainId_campaign: { domainId, campaign: name } },
        create: { domainId, campaign: name, amount: BigInt(rupees) },
        update: { amount: BigInt(rupees) },
      })
    }
    return { campaign: name, spend: rupees || null }
  })
}

/** OWNER: Meta reporting status. The token is never returned. */
export const onGetMetaConversions = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const config = await client.metaConversionsConfig.findUnique({
      where: { domainId },
      select: { pixelId: true, testEventCode: true, isActive: true, lastSentAt: true, lastError: true, lastErrorAt: true },
    })
    if (!config) return null
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    const groups = await client.metaConversionDelivery.groupBy({
      by: ['status'],
      where: { domainId, createdAt: { gte: since } },
      _count: { _all: true },
    })
    const last7Days = Object.fromEntries(groups.map((g) => [g.status, g._count._all]))
    return { ...config, last7Days }
  })
}

const SaveInput = z.object({
  pixelId: PixelId,
  accessToken: z.string().trim().max(1000).optional(),
  testEventCode: z.union([TestCode, z.literal('')]).optional(),
  isActive: z.boolean(),
})

/** OWNER: connect or update. The token is required the first time only. */
export const onSaveMetaConversions = async (domainId: string, input: z.input<typeof SaveInput>) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const data = SaveInput.parse(input)
    const token = data.accessToken ? data.accessToken : null
    if (token && token.length < 20) throw new HttpError(400, 'META_TOKEN_INVALID')
    const existing = await client.metaConversionsConfig.findUnique({ where: { domainId }, select: { id: true } })
    if (!existing && !token) throw new HttpError(400, 'META_TOKEN_REQUIRED')
    const fields = {
      pixelId: data.pixelId,
      testEventCode: data.testEventCode || null,
      isActive: data.isActive,
      ...(token ? { accessTokenCiphertext: encryptSecret(domainId, token), lastError: null, lastErrorAt: null } : {}),
    }
    if (existing) {
      await client.metaConversionsConfig.update({ where: { domainId }, data: fields })
    } else {
      await client.metaConversionsConfig.create({ data: { domainId, ...fields, accessTokenCiphertext: encryptSecret(domainId, token!) } })
    }
    return { saved: true }
  })
}

/** OWNER: stop reporting and forget the token. */
export const onDisconnectMetaConversions = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    await client.metaConversionsConfig.deleteMany({ where: { domainId } })
    await client.metaConversionDelivery.updateMany({
      where: { domainId, status: { in: ['PENDING', 'PROCESSING'] } },
      data: { status: 'SKIPPED', lastError: 'Meta reporting is off' },
    })
    return { disconnected: true }
  })
}

/** OWNER: one test event, visible only under Events Manager → Test events. */
export const onSendMetaTestEvent = async (domainId: string, testEventCode: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const code = TestCode.parse(testEventCode)
    const res = await sendMetaTestEvent(domainId, code)
    return res.ok ? { ok: true as const, received: res.received } : { ok: false as const, error: res.error }
  })
}
