import 'server-only'
import crypto from 'crypto'
import type { Prisma } from '@prisma/client'
import { WEBHOOK_API_VERSION, type WebhookEnvelope, type WebhookEventType } from '@/lib/webhooks/events'

type Db = Prisma.TransactionClient

/**
 * Records one business event for every active endpoint subscribed to it,
 * inside the caller's transaction: the deliveries exist if and only if the
 * business write commits. `build` runs only when someone is subscribed, so
 * domains without a CRM pay one indexed query.
 *
 * `occurrenceKey` names the real-world occurrence (e.g. the lead id for
 * lead.created); a retried request with the same key adds nothing.
 */
export async function emitWebhookEvent(
  db: Db,
  input: {
    domainId: string
    type: Exclude<WebhookEventType, 'ping'>
    occurrenceKey: string
    build: () => Promise<unknown | null>
  }
): Promise<number> {
  const endpoints = await db.webhookEndpoint.findMany({
    where: { domainId: input.domainId, isActive: true, events: { has: input.type } },
    select: { id: true },
  })
  if (endpoints.length === 0) return 0
  const data = await input.build()
  if (data == null) return 0
  const domain = await db.domain.findUnique({ where: { id: input.domainId }, select: { id: true, name: true } })
  if (!domain) return 0

  const eventId = crypto.randomUUID()
  const envelope: WebhookEnvelope = {
    id: eventId,
    type: input.type,
    apiVersion: WEBHOOK_API_VERSION,
    createdAt: new Date().toISOString(),
    domain,
    data,
  }
  const result = await db.webhookDelivery.createMany({
    data: endpoints.map((e) => ({
      domainId: input.domainId,
      endpointId: e.id,
      eventId,
      eventType: input.type,
      payload: envelope as unknown as Prisma.InputJsonValue,
      idempotencyKey: `${e.id}:${input.type}:${input.occurrenceKey}`,
    })),
    skipDuplicates: true,
  })
  return result.count
}
