import 'server-only'
import { HttpError } from '@/lib/http'
import { sendMail } from '@/lib/mail'
import { generateICS } from '@/lib/ics'
import { createSessionToken, hashToken } from '@/lib/session'
import { createBookingAtomic, isBookingConflictError } from '@/lib/slots'
import { getEnv } from '@/env'
import { logger } from '@/lib/logger'

export type BookVisitInput = {
  domainId: string
  roomId: string
  startsAt: Date
  name: string
  /** Required unless `customerId` is given; without one the visitor gets no email. */
  email?: string | null
  customerId?: string
  phone?: string | null
  visitorTimezone?: string | null
}

/**
 * Books a visit atomically (slot validation and the overlap constraint in one
 * transaction), then emails the team and the visitor. Mail runs after commit,
 * so a mail failure never rolls the booking back. Used by the widget's
 * booking form and by the AI agent.
 */
export async function bookVisit(input: BookVisitInput) {
  if (isNaN(input.startsAt.getTime())) throw new HttpError(400, 'INVALID_TIMES')
  const manageToken = createSessionToken().token

  let created
  try {
    created = await createBookingAtomic({
      domainId: input.domainId,
      chatRoomId: input.roomId,
      startsAt: input.startsAt,
      email: input.email ?? null,
      customerId: input.customerId,
      name: input.name,
      phone: input.phone ?? null,
      visitorTimezone: input.visitorTimezone ?? null,
      manageTokenHash: hashToken(manageToken),
    })
  } catch (error) {
    if (isBookingConflictError(error)) throw new HttpError(409, 'SLOT_UNAVAILABLE')
    throw error
  }

  const { booking, customer, domainConfig, endsAt } = created
  const appUrl = getEnv().NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  const manageUrl = `${appUrl}/manage/${booking.id}?token=${manageToken}`
  const ics = generateICS({
    bookingId: booking.id,
    domainName: domainConfig.name,
    customerName: input.name,
    customerEmail: input.email ?? customer.email ?? '',
    startsAt: input.startsAt,
    endsAt,
    manageUrl,
  })

  const tz = input.visitorTimezone ?? undefined
  const tzLabel = tz ? ` (${tz})` : ''
  const startLabel = input.startsAt.toLocaleString(undefined, { timeZone: tz }) + tzLabel
  const endLabel = endsAt.toLocaleString(undefined, { timeZone: tz }) + tzLabel

  try {
    if (domainConfig.notificationEmails.length) {
      await sendMail({
        to: domainConfig.notificationEmails,
        subject: 'New booking confirmed',
        text: `A new booking has been confirmed.\nCustomer: ${input.name || input.email || input.phone || 'Visitor'}\nDate: ${startLabel} - ${endLabel}\nManage: ${manageUrl}`,
      })
    }
    const visitorEmail = input.email ?? customer.email
    if (visitorEmail) await sendMail({
      to: visitorEmail,
      subject: `Appointment confirmed - ${domainConfig.name}`,
      text: `Hi ${input.name || ''},\n\nYour appointment with ${domainConfig.name} has been confirmed.\n\nDate: ${startLabel} - ${endLabel}\nManage your appointment: ${manageUrl}`,
      attachments: [{ filename: 'appointment.ics', content: ics, contentType: 'text/calendar' }],
    })
  } catch (error) {
    logger.warn('booking email failed', { bookingId: booking.id, error: error instanceof Error ? error.message : String(error) })
  }

  return { booking, customer, endsAt, manageUrl, timezone: domainConfig.timezone }
}
