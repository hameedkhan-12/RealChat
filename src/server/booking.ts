import 'server-only'
import { HttpError } from '@/lib/http'
import { sendMail } from '@/lib/mail'
import { generateICS } from '@/lib/ics'
import { createSessionToken, hashToken } from '@/lib/session'
import { createBookingAtomic, isBookingConflictError } from '@/lib/slots'
import { getEnv } from '@/env'
import { logger } from '@/lib/logger'
import { visitWhen, visitWhenForTeam } from '@/lib/overseas'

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
  mode?: 'SITE' | 'VIDEO'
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
      mode: input.mode,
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
    location: booking.mode === 'VIDEO' ? (booking.meetingUrl ?? 'WhatsApp video call') : null,
  })

  const video = booking.mode === 'VIDEO'
  const kind = video ? 'video call' : 'visit'
  const howLine = video
    ? booking.meetingUrl
      ? `\nJoin the video call: ${booking.meetingUrl}`
      : '\nWe will call you on WhatsApp video at this time.'
    : ''

  try {
    if (domainConfig.notificationEmails.length) {
      await sendMail({
        to: domainConfig.notificationEmails,
        subject: video ? 'New video call booked' : 'New booking confirmed',
        text: `A new ${kind} has been booked.\nCustomer: ${input.name || input.email || input.phone || 'Visitor'}\nWhen: ${visitWhenForTeam(input.startsAt, domainConfig.timezone, input.visitorTimezone)}${video ? `\nType: video call${booking.meetingUrl ? ` (${booking.meetingUrl})` : ' on WhatsApp'}` : ''}\nManage: ${manageUrl}`,
      })
    }
    const visitorEmail = input.email ?? customer.email
    if (visitorEmail) await sendMail({
      to: visitorEmail,
      subject: `${video ? 'Video call' : 'Appointment'} confirmed - ${domainConfig.name}`,
      text: `Hi ${input.name || ''},\n\nYour ${kind} with ${domainConfig.name} has been confirmed.\n\nWhen: ${visitWhen(input.startsAt, domainConfig.timezone, input.visitorTimezone)}${howLine}\nManage your appointment: ${manageUrl}`,
      attachments: [{ filename: 'appointment.ics', content: ics, contentType: 'text/calendar' }],
    })
  } catch (error) {
    logger.warn('booking email failed', { bookingId: booking.id, error: error instanceof Error ? error.message : String(error) })
  }

  return { booking, customer, endsAt, manageUrl, timezone: domainConfig.timezone }
}
