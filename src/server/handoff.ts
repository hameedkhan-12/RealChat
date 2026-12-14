import 'server-only'
import { client } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { requestHandoff } from '@/server/conversation-ownership'
import { enqueueBusinessNotifications } from '@/server/communications/communication.service'
import { isWithinOfficeHours } from '@/server/office-hours'
import { emitWebhookEvent } from '@/server/webhooks/emit'
import { roomSnapshot } from '@/server/webhooks/payloads'

const warn = (msg: string, roomId: string, error: unknown) =>
  logger.warn(msg, { roomId, error: error instanceof Error ? error.message : String(error) })

/**
 * Hands a conversation to the sales team: BOT → WAITING_AGENT, then the CRM
 * webhook and team notifications (only on a real transition), then whether
 * the office is open. Used by the widget button and by the AI agent.
 */
export async function escalateToHuman(room: { id: string; domainId: string; hasCustomer: boolean }) {
  const result = await requestHandoff(room.id, room.domainId)

  if (result.transitioned) {
    try {
      await client.$transaction((tx) =>
        emitWebhookEvent(tx, {
          domainId: room.domainId,
          type: 'handoff.requested',
          occurrenceKey: `${room.id}:${Date.now()}`,
          build: () => roomSnapshot(tx, room.id),
        })
      )
    } catch (error) {
      warn('handoff webhook enqueue failed', room.id, error)
    }
    if (room.hasCustomer) {
      try {
        // Idempotent per room: repeated requests cannot duplicate it.
        await enqueueBusinessNotifications(client, {
          domainId: room.domainId,
          eventType: 'HANDOFF_REQUESTED',
          roomId: room.id,
          occurrenceKey: room.id,
        })
      } catch (error) {
        // A notification failure must not fail a completed handoff.
        warn('handoff notification enqueue failed', room.id, error)
      }
    }
  }

  // Out of hours the request still waits for the team; callers tell the
  // visitor so and offer a callback or a booking.
  let offline = false
  try {
    offline = !(await isWithinOfficeHours(client, room.domainId))
  } catch (error) {
    warn('office hours check failed', room.id, error)
  }
  return { ...result, offline }
}
