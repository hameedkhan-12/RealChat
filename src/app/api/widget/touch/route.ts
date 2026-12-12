import { NextResponse } from 'next/server'
import { handle, readJson, assertSameOrigin, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireWidgetSession } from '@/lib/widget-auth'
import { WidgetTouchBody } from '@/lib/validation'
import { buildTouch } from '@/lib/attribution'
import { recordAttributionTouch } from '@/server/attribution'

/**
 * Record the latest marketing touch for an already-authenticated visitor
 * session. Used when a stored session is restored on a later visit: the session
 * keeps its immutable first touch, while the last touch is updated only when the
 * new visit actually carries acquisition data.
 */
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req)
  const ip = getClientIp(req)
  const ipLimit = await rateLimit(`touch:ip:${ip}`, 60, 60, true)
  if (!ipLimit.success) throw new HttpError(429, 'RATE_LIMITED')

  const { room } = await requireWidgetSession(req)
  const roomLimit = await rateLimit(`touch:room:${room.id}`, 30, 60, true)
  if (!roomLimit.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, WidgetTouchBody, 4096)
  const touch = buildTouch({
    pageUrl: input.pageUrl,
    utm: input.utm,
    referrer: input.referrer,
    gclid: input.gclid,
    fbclid: input.fbclid,
    at: new Date(),
  })

  const result = await recordAttributionTouch({
    domainId: room.domainId,
    roomId: room.id,
    touch,
  })

  return NextResponse.json(
    { ok: true, updated: result.updated },
    { headers: { 'Cache-Control': 'no-store' } }
  )
})
