import { NextResponse } from 'next/server'
import { handle, readJson, assertSameOrigin, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireWidgetSession } from '@/lib/widget-auth'
import { sendMail } from '@/lib/mail'
import { generateICS } from '@/lib/ics'
import { BookingBody } from '@/lib/validation'
import { createSessionToken, hashToken } from '@/lib/session'
import { createBookingAtomic, isBookingConflictError } from '@/lib/slots'

export const POST = handle(async (req: Request): Promise<NextResponse> => {
  assertSameOrigin(req)
  const ip = getClientIp(req)
  const rl = await rateLimit(`book:ip:${ip}`, 10, 60, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const { room } = await requireWidgetSession(req)
  const sessionRl = await rateLimit(`book:room:${room.id}`, 20, 60, true)
  if (!sessionRl.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, BookingBody, 4096)

  const s = new Date(input.startsAt)
  if (isNaN(s.getTime())) throw new HttpError(400, 'INVALID_TIMES')

  const manageToken = createSessionToken().token

  // Validation, customer/booking writes and the room touch are one atomic
  // transaction. The exclusion constraint rejects the loser of a race.
  let created
  try {
    created = await createBookingAtomic({
      domainId: room.domainId,
      chatRoomId: room.id,
      startsAt: s,
      email: input.email,
      name: input.name,
      phone: input.phone ?? null,
      visitorTimezone: input.visitorTimezone ?? null,
      manageTokenHash: hashToken(manageToken),
    })
  } catch (error) {
    if (isBookingConflictError(error)) {
      throw new HttpError(409, 'SLOT_UNAVAILABLE')
    }
    throw error
  }

  const { booking, customer, domainConfig, endsAt: e } = created

  // Send confirmation email (visitor + tenant). Email runs after the booking
  // transaction commits, so a mail failure cannot roll the booking back.
  const emails = domainConfig.notificationEmails

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  const manageUrl = `${appUrl}/manage/${booking.id}?token=${manageToken}`
  const ics = generateICS({
    bookingId: booking.id,
    domainName: domainConfig.name,
    customerName: input.name,
    customerEmail: input.email,
    startsAt: s,
    endsAt: e,
    manageUrl,
  })

  const visitorTzLabel = input.visitorTimezone ? ` (${input.visitorTimezone})` : ''
  const startLabel = s.toLocaleString(undefined, { timeZone: input.visitorTimezone }) + visitorTzLabel
  const endLabel = e.toLocaleString(undefined, { timeZone: input.visitorTimezone }) + visitorTzLabel

  try {
    if (emails.length) {
      await sendMail({
        to: emails,
        subject: 'New booking confirmed',
        text: `A new booking has been confirmed.\nCustomer: ${input.name || input.email}\nDate: ${startLabel} - ${endLabel}\nManage: ${manageUrl}`,
      })
    }
    await sendMail({
      to: input.email,
      subject: `Appointment confirmed - ${domainConfig.name}`,
      text: `Hi ${input.name || ''},\n\nYour appointment with ${domainConfig.name} has been confirmed.\n\nDate: ${startLabel} - ${endLabel}\nManage your appointment: ${manageUrl}`,
      attachments: [{ filename: 'appointment.ics', content: ics, contentType: 'text/calendar' }],
    })
  } catch {
    // email failure should not break the booking
  }

  return NextResponse.json(
    { ok: true, bookingId: booking.id, customerId: customer.id, manageUrl },
    { headers: { 'Cache-Control': 'no-store' } }
  )
})
