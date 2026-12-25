import { NextResponse } from 'next/server'
import { handle, readJson, assertSameOrigin, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireWidgetSession } from '@/lib/widget-auth'
import { BookingBody } from '@/lib/validation'
import { bookVisit } from '@/server/booking'

export const POST = handle(async (req: Request): Promise<NextResponse> => {
  assertSameOrigin(req)
  const ip = getClientIp(req)
  const rl = await rateLimit(`book:ip:${ip}`, 10, 60, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const { room, customer: known } = await requireWidgetSession(req)
  const sessionRl = await rateLimit(`book:room:${room.id}`, 20, 60, true)
  if (!sessionRl.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, BookingBody, 4096)

  // The visitor of this chat is the buyer: details they typed now win, and
  // what the questionnaire already collected fills the rest.
  const name = input.name ?? known?.name ?? null
  const email = input.email ?? known?.email ?? null
  const phone = input.phone ?? known?.phone ?? null
  if (!name) throw new HttpError(400, 'NAME_REQUIRED')
  if (!email && !phone) throw new HttpError(400, 'CONTACT_REQUIRED')

  // Validation, customer/booking writes and the room touch are one atomic
  // transaction; the exclusion constraint rejects the loser of a race.
  const { booking, customer, manageUrl } = await bookVisit({
    domainId: room.domainId,
    roomId: room.id,
    customerId: room.customerId,
    startsAt: new Date(input.startsAt),
    email,
    name,
    phone,
    visitorTimezone: input.visitorTimezone ?? null,
    mode: input.mode,
  })

  return NextResponse.json(
    { ok: true, bookingId: booking.id, customerId: customer.id, manageUrl, emailed: Boolean(email) },
    { headers: { 'Cache-Control': 'no-store' } }
  )
})
