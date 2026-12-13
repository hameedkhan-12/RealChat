import 'server-only'
import crypto from 'crypto'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { sanitizeProviderError } from '@/lib/communications'
import { enqueue, TASKS } from '@/server/jobs/queue'
import { processWhatsAppWebhook, type WebhookResult, type WhatsAppWebhookPayload } from './inbound'

const MAX_ATTEMPTS = 10

/**
 * Persists a verified webhook body. In `queue` mode the processing job is
 * added in the same transaction, so a stored event always has a job.
 */
export async function recordWhatsAppEvent(
  rawBody: string,
  payload: WhatsAppWebhookPayload,
  mode: 'inline' | 'queue'
): Promise<string> {
  const bodySha256 = crypto.createHash('sha256').update(rawBody).digest('hex')
  return client.$transaction(async (tx) => {
    const event = await tx.inboundEvent.create({
      data: { provider: 'whatsapp', bodySha256, payload: payload as Prisma.InputJsonValue },
      select: { id: true },
    })
    if (mode === 'queue') {
      await enqueue(tx, TASKS.whatsappInbound, { eventId: event.id }, {
        jobKey: `inbound:${event.id}`,
        maxAttempts: MAX_ATTEMPTS,
      })
    }
    return event.id
  })
}

/**
 * Processes one stored event. Safe to run more than once: message handling
 * is idempotent per provider message id. Throws on failure so the worker
 * retries with backoff; the error is recorded on the event either way.
 */
export async function processInboundEvent(eventId: string): Promise<WebhookResult | null> {
  const event = await client.inboundEvent.findUnique({
    where: { id: eventId },
    select: { status: true, payload: true },
  })
  if (!event || event.status === 'PROCESSED') return null
  try {
    const result = await processWhatsAppWebhook(event.payload as WhatsAppWebhookPayload)
    await client.inboundEvent.update({
      where: { id: eventId },
      data: { status: 'PROCESSED', processedAt: new Date(), attempts: { increment: 1 }, lastError: null },
    })
    return result
  } catch (error) {
    await client.inboundEvent.update({
      where: { id: eventId },
      data: { status: 'FAILED', attempts: { increment: 1 }, lastError: sanitizeProviderError(error) },
    })
    throw error
  }
}
