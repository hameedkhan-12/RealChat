import { NextResponse } from 'next/server'
import { handle, assertSameOrigin, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireWidgetSession } from '@/lib/widget-auth'
import { client } from '@/lib/prisma'
import { requestHandoff } from '@/server/conversation-ownership'
import { enqueueBusinessNotifications } from '@/server/communications/communication.service'
import { logger } from '@/lib/logger'
import { isWithinOfficeHours } from '@/server/office-hours'
import { emitWebhookEvent } from '@/server/webhooks/emit'
import { roomSnapshot } from '@/server/webhooks/payloads'

export const POST = handle(async (req: Request): Promise<NextResponse> => {
  assertSameOrigin(req)
  const ip = getClientIp(req)
  const rl = await rateLimit(`handoff:${ip}`, 10, 60, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const { room } = await requireWidgetSession(req)

  // Delegate to centralized ownership service (atomic BOT → WAITING_AGENT,
  // idempotent on repeated requests, publishes after commit). Requesting a
  // human never assigns a human owner.
  const result = await requestHandoff(room.id, room.domainId)

  // A record is created only on the transition that actually created the
  // request; repeated requests cannot duplicate the notification. Delivery is
  // handled by the communications worker, never inline in this request.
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
      logger.warn('handoff webhook enqueue failed', {
        roomId: room.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (result.transitioned && room.customer) {
    try {
      await enqueueBusinessNotifications(client, {
        domainId: room.domainId,
        eventType: 'HANDOFF_REQUESTED',
        roomId: room.id,
        occurrenceKey: room.id,
      })
    } catch (error) {
      // A notification failure must not fail a completed handoff.
      logger.warn('handoff notification enqueue failed', {
        roomId: room.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // Out of hours the request still waits for the team, but the visitor is told
  // so and offered a callback or a booking instead of an open-ended wait.
  let offline = false
  try {
    offline = !(await isWithinOfficeHours(client, room.domainId))
  } catch (error) {
    logger.warn('office hours check failed', {
      roomId: room.id,
      error: error instanceof Error ? error.message : String(error),
    })
  }

  return NextResponse.json({
    ok: true,
    chatRoomId: result.chatRoomId,
    status: result.status,
    offline,
    offlineMessage: offline ? room.domain.chatBot?.offlineMessage?.trim() || null : null,
    hasPhone: Boolean(room.customer?.phone?.trim()),
  })
})