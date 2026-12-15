'use server'

import { z } from 'zod'
import { client } from '@/lib/prisma'
import { action } from '@/lib/action'
import { assertFeature, workspaceIdOf } from '@/server/billing'
import { requireDomainAccess } from '@/lib/auth'
import { HttpError } from '@/lib/errors'
import { encryptSecret } from '@/lib/secret-box'
import { WEBHOOK_EVENTS } from '@/lib/webhooks/events'
import { generateWebhookSecret } from '@/server/webhooks/signing'
import { parseWebhookUrl, WebhookUrlError } from '@/server/webhooks/url-safety'
import { sendTestWebhook } from '@/server/webhooks/deliver'

const Id = z.string().uuid()
const EventType = z.enum(WEBHOOK_EVENTS.map((e) => e.type) as [string, ...string[]])
const Events = z.array(EventType).min(1).max(WEBHOOK_EVENTS.length).transform((list) => [...new Set(list)])
const MAX_ENDPOINTS = 10

function checkedUrl(raw: string): string {
  try {
    return parseWebhookUrl(raw).toString()
  } catch (error) {
    if (error instanceof WebhookUrlError) throw new HttpError(400, error.code)
    throw error
  }
}

const endpointSelect = {
  id: true,
  url: true,
  description: true,
  events: true,
  isActive: true,
  disabledReason: true,
  consecutiveFailures: true,
  lastSuccessAt: true,
  lastFailureAt: true,
  createdAt: true,
} as const

/** OWNER: endpoints with their latest deliveries. Secrets never leave the server. */
export const onListWebhookEndpoints = async (domainId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    return client.webhookEndpoint.findMany({
      where: { domainId },
      orderBy: { createdAt: 'asc' },
      select: {
        ...endpointSelect,
        deliveries: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true,
            eventType: true,
            status: true,
            attempts: true,
            lastStatusCode: true,
            lastError: true,
            nextAttemptAt: true,
            deliveredAt: true,
            createdAt: true,
          },
        },
      },
    })
  })
}

const CreateEndpoint = z.object({
  url: z.string().trim().min(1).max(2_000),
  description: z.string().trim().max(200).optional(),
  events: Events,
})

/** OWNER: add an endpoint. The signing secret is returned this once. */
export const onCreateWebhookEndpoint = async (domainId: string, input: z.input<typeof CreateEndpoint>) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const data = CreateEndpoint.parse(input)
    const url = checkedUrl(data.url)
    await assertFeature(await workspaceIdOf(domainId), 'crmWebhooks')
    const count = await client.webhookEndpoint.count({ where: { domainId } })
    if (count >= MAX_ENDPOINTS) throw new HttpError(409, 'WEBHOOK_ENDPOINT_LIMIT')
    const secret = generateWebhookSecret()
    const endpoint = await client.webhookEndpoint.create({
      data: {
        domainId,
        url,
        description: data.description || null,
        events: data.events,
        secretCiphertext: encryptSecret(domainId, secret),
      },
      select: endpointSelect,
    })
    return { endpoint, secret }
  })
}

const UpdateEndpoint = z.object({
  events: Events.optional(),
  isActive: z.boolean().optional(),
  description: z.string().trim().max(200).nullable().optional(),
})

/** OWNER: change events, pause or resume. Resuming clears an automatic stop. */
export const onUpdateWebhookEndpoint = async (domainId: string, endpointId: string, input: z.input<typeof UpdateEndpoint>) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const data = UpdateEndpoint.parse(input)
    const updated = await client.webhookEndpoint.updateMany({
      where: { id: Id.parse(endpointId), domainId },
      data: {
        ...(data.events ? { events: data.events } : {}),
        ...(data.description !== undefined ? { description: data.description || null } : {}),
        ...(data.isActive !== undefined
          ? { isActive: data.isActive, ...(data.isActive ? { disabledReason: null, consecutiveFailures: 0 } : {}) }
          : {}),
      },
    })
    if (updated.count === 0) throw new HttpError(404, 'WEBHOOK_ENDPOINT_NOT_FOUND')
    return client.webhookEndpoint.findUniqueOrThrow({ where: { id: endpointId }, select: endpointSelect })
  })
}

/** OWNER: new signing secret, returned once. The old one stops working at once. */
export const onRotateWebhookSecret = async (domainId: string, endpointId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const secret = generateWebhookSecret()
    const updated = await client.webhookEndpoint.updateMany({
      where: { id: Id.parse(endpointId), domainId },
      data: { secretCiphertext: encryptSecret(domainId, secret) },
    })
    if (updated.count === 0) throw new HttpError(404, 'WEBHOOK_ENDPOINT_NOT_FOUND')
    return { secret }
  })
}

export const onDeleteWebhookEndpoint = async (domainId: string, endpointId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const deleted = await client.webhookEndpoint.deleteMany({ where: { id: Id.parse(endpointId), domainId } })
    if (deleted.count === 0) throw new HttpError(404, 'WEBHOOK_ENDPOINT_NOT_FOUND')
    return { deleted: true }
  })
}

/** OWNER: send a signed `ping` now and report what the receiver answered. */
export const onSendTestWebhook = async (domainId: string, endpointId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const endpoint = await client.webhookEndpoint.findFirst({ where: { id: Id.parse(endpointId), domainId }, select: { id: true } })
    if (!endpoint) throw new HttpError(404, 'WEBHOOK_ENDPOINT_NOT_FOUND')
    const result = await sendTestWebhook(endpoint.id, domainId)
    return { ok: result.ok, statusCode: result.statusCode, error: result.error }
  })
}

/** OWNER: queue a failed delivery again with a fresh set of attempts. */
export const onRetryWebhookDelivery = async (domainId: string, deliveryId: string) => {
  return action(async () => {
    await requireDomainAccess(Id.parse(domainId), 'OWNER')
    const updated = await client.webhookDelivery.updateMany({
      where: { id: Id.parse(deliveryId), domainId, status: 'FAILED', eventType: { not: 'ping' } },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: null, lastError: null },
    })
    if (updated.count === 0) throw new HttpError(409, 'WEBHOOK_DELIVERY_NOT_RETRYABLE')
    return { queued: true }
  })
}
