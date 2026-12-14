import { NextResponse } from 'next/server'
import { handle, assertSameOrigin, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireWidgetSession } from '@/lib/widget-auth'
import { escalateToHuman } from '@/server/handoff'

export const POST = handle(async (req: Request): Promise<NextResponse> => {
  assertSameOrigin(req)
  const ip = getClientIp(req)
  const rl = await rateLimit(`handoff:${ip}`, 10, 60, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const { room } = await requireWidgetSession(req)

  // Atomic BOT → WAITING_AGENT (idempotent), CRM webhook and team
  // notifications on the real transition, and the office-hours check.
  const result = await escalateToHuman({ id: room.id, domainId: room.domainId, hasCustomer: Boolean(room.customer) })
  const offline = result.offline

  return NextResponse.json({
    ok: true,
    chatRoomId: result.chatRoomId,
    status: result.status,
    offline,
    offlineMessage: offline ? room.domain.chatBot?.offlineMessage?.trim() || null : null,
    hasPhone: Boolean(room.customer?.phone?.trim()),
  })
})