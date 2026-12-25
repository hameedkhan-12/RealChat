import 'server-only'

import type { DomainMemberRole } from '@prisma/client'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { allowedLeadTransitions } from '@/lib/lead-stages'
import { outcomesFor, type AppointmentRow, type BookingOutcome } from '@/lib/appointments'
import { changeLeadStatus } from '@/server/leads'

/** How many finished visits the page shows. Booked ones are always all shown. */
export const PAST_APPOINTMENTS = 50

/**
 * Every booked visit plus the latest finished ones for one website, each with
 * the buyer's newest lead. Callers must have checked access to `domainId`.
 */
export async function listAppointments(domainId: string): Promise<AppointmentRow[]> {
  const select = {
    id: true,
    name: true,
    email: true,
    phone: true,
    startsAt: true,
    endsAt: true,
    status: true,
    notes: true,
    mode: true,
    meetingUrl: true,
    visitorTimezone: true,
    customerId: true,
    customer: { select: { name: true } },
    assignedTo: { select: { fullname: true } },
  } as const
  const [booked, finished] = await Promise.all([
    client.booking.findMany({ where: { domainId, status: 'CONFIRMED' }, orderBy: { startsAt: 'asc' }, select }),
    client.booking.findMany({ where: { domainId, status: { not: 'CONFIRMED' } }, orderBy: { startsAt: 'desc' }, take: PAST_APPOINTMENTS, select }),
  ])
  const bookings = [...booked, ...finished]
  const customerIds = [...new Set(bookings.map((b) => b.customerId).filter((id): id is string => !!id))]
  const leads = customerIds.length
    ? await client.lead.findMany({
        where: { domainId, customerId: { in: customerIds } },
        orderBy: { createdAt: 'desc' },
        select: { customerId: true, status: true, roomId: true },
      })
    : []
  const leadOf = new Map<string, { status: string; roomId: string }>()
  for (const l of leads) if (!leadOf.has(l.customerId)) leadOf.set(l.customerId, { status: l.status, roomId: l.roomId })

  return bookings.map((b) => ({
    id: b.id,
    name: b.name || b.customer?.name || 'Unnamed visitor',
    email: b.email,
    phone: b.phone,
    startsAt: b.startsAt.toISOString(),
    endsAt: b.endsAt.toISOString(),
    status: b.status,
    notes: b.notes,
    agent: b.assignedTo?.fullname ?? null,
    customerId: b.customerId,
    lead: b.customerId ? (leadOf.get(b.customerId) ?? null) : null,
    video: b.mode === 'VIDEO',
    meetingUrl: b.meetingUrl,
    visitorTimezone: b.visitorTimezone,
  }))
}

/**
 * Record how a visit went. "Visited" also moves the buyer's lead from "Visit
 * booked" to "Visited" when that is the next stage. The after-visit message
 * still goes out for visited and no-show visits (it doubles as the no-show
 * nudge); a cancelled visit gets none.
 */
export async function setAppointmentOutcome(input: {
  domainId: string
  bookingId: string
  outcome: BookingOutcome
  actorUserId: string
  role: DomainMemberRole
  now?: Date
}): Promise<{ status: BookingOutcome; leadMoved: boolean }> {
  const now = input.now ?? new Date()
  const booking = await client.booking.findFirst({
    where: { id: input.bookingId, domainId: input.domainId },
    select: { id: true, status: true, startsAt: true, customerId: true },
  })
  if (!booking) throw new HttpError(404, 'BOOKING_NOT_FOUND')
  if (!outcomesFor({ status: booking.status, startsAt: booking.startsAt.toISOString() }, now).includes(input.outcome)) {
    throw new HttpError(409, booking.startsAt > now && input.outcome !== 'CANCELLED' ? 'VISIT_NOT_STARTED' : 'BOOKING_CHANGED')
  }

  // Guard on the status we read, so two people clicking at once cannot both win.
  const { count } = await client.booking.updateMany({
    where: { id: booking.id, domainId: input.domainId, status: booking.status },
    data: { status: input.outcome, ...(input.outcome === 'CANCELLED' ? { cancelledAt: now } : {}) },
  })
  if (count === 0) throw new HttpError(409, 'BOOKING_CHANGED')

  let leadMoved = false
  if (input.outcome === 'COMPLETED' && booking.customerId) {
    const lead = await client.lead.findFirst({
      where: { domainId: input.domainId, customerId: booking.customerId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true },
    })
    if (lead && allowedLeadTransitions(lead.status, input.role).includes('SITE_VISIT_COMPLETED')) {
      const res = await changeLeadStatus({
        leadId: lead.id,
        domainId: input.domainId,
        actorUserId: input.actorUserId,
        role: input.role,
        status: 'SITE_VISIT_COMPLETED',
        note: 'Marked visited on the Appointments page',
      })
      leadMoved = res.changed
    }
  }
  return { status: input.outcome, leadMoved }
}
