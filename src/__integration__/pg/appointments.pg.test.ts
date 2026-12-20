import { describe, it, expect, afterEach } from 'vitest'
import { client } from '@/lib/prisma'
import { listAppointments, setAppointmentOutcome } from '@/server/bookings/appointments'
import { uid, seedDomain, seedCustomer, seedRoom, seedLead, seedUser, seedBooking, cleanup } from './seed'

const NOW = new Date('2026-12-20T09:00:00Z')
const HOUR = 3_600_000
const at = (h: number) => new Date(NOW.getTime() + h * HOUR)

describe('appointments (real PostgreSQL)', () => {
  afterEach(cleanup)

  it('marks a visit visited and moves the lead from "Visit booked" to "Visited"', async () => {
    const domain = await seedDomain()
    const agent = await seedUser({ fullname: 'Asma Tariq' })
    const customer = await seedCustomer({ domainId: domain.id, name: 'Bilal Ahmed' })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE' })
    const lead = await seedLead({ domainId: domain.id, customerId: customer.id, roomId: room.id, status: 'SITE_VISIT_SCHEDULED' })
    const visit = await seedBooking({ domainId: domain.id, customerId: customer.id, startsAt: at(-2), endsAt: at(-1), name: 'Bilal Ahmed' })
    const later = await seedBooking({ domainId: domain.id, customerId: customer.id, startsAt: at(20), endsAt: at(21) })

    const rows = await listAppointments(domain.id)
    expect(rows.find((r) => r.id === visit.id)).toMatchObject({ name: 'Bilal Ahmed', customerId: customer.id, lead: { status: 'SITE_VISIT_SCHEDULED', roomId: room.id } })

    const base = { domainId: domain.id, actorUserId: agent.id, role: 'AGENT' as const, now: NOW }
    // A visit that has not happened yet can only be cancelled.
    await expect(setAppointmentOutcome({ ...base, bookingId: later.id, outcome: 'COMPLETED' })).rejects.toMatchObject({ code: 'VISIT_NOT_STARTED' })

    expect(await setAppointmentOutcome({ ...base, bookingId: visit.id, outcome: 'COMPLETED' })).toEqual({ status: 'COMPLETED', leadMoved: true })
    expect((await client.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe('SITE_VISIT_COMPLETED')
    const history = await client.leadStageHistory.findMany({ where: { leadId: lead.id } })
    expect(history).toEqual([expect.objectContaining({ fromStatus: 'SITE_VISIT_SCHEDULED', toStatus: 'SITE_VISIT_COMPLETED', changedById: agent.id })])

    // Correcting a wrong click does not move the lead again.
    expect(await setAppointmentOutcome({ ...base, bookingId: visit.id, outcome: 'NO_SHOW' })).toEqual({ status: 'NO_SHOW', leadMoved: false })
    await expect(setAppointmentOutcome({ ...base, bookingId: visit.id, outcome: 'CANCELLED' })).rejects.toMatchObject({ code: 'BOOKING_CHANGED' })

    expect(await setAppointmentOutcome({ ...base, bookingId: later.id, outcome: 'CANCELLED' })).toEqual({ status: 'CANCELLED', leadMoved: false })
    expect((await client.booking.findUniqueOrThrow({ where: { id: later.id } })).cancelledAt).toEqual(NOW)
  })

  it('leaves a lead in another stage where it is, and never touches another website', async () => {
    const domain = await seedDomain()
    const other = await seedDomain()
    const owner = await seedUser({ fullname: 'Hameed Khan' })
    const customer = await seedCustomer({ domainId: domain.id, name: 'Sara' })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE' })
    const lead = await seedLead({ domainId: domain.id, customerId: customer.id, roomId: room.id, status: 'NEGOTIATION' })
    const visit = await seedBooking({ domainId: domain.id, customerId: customer.id, startsAt: at(-3), endsAt: at(-2) })
    const walkIn = await seedBooking({ domainId: domain.id, startsAt: at(-5), endsAt: at(-4), name: 'Walk-in' })

    const base = { actorUserId: owner.id, role: 'OWNER' as const, now: NOW }
    expect(await setAppointmentOutcome({ ...base, domainId: domain.id, bookingId: visit.id, outcome: 'COMPLETED' })).toEqual({ status: 'COMPLETED', leadMoved: false })
    expect((await client.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe('NEGOTIATION')
    expect(await setAppointmentOutcome({ ...base, domainId: domain.id, bookingId: walkIn.id, outcome: 'COMPLETED' })).toEqual({ status: 'COMPLETED', leadMoved: false })

    const foreign = await seedBooking({ domainId: other.id, startsAt: at(-3), endsAt: at(-2) })
    await expect(setAppointmentOutcome({ ...base, domainId: domain.id, bookingId: foreign.id, outcome: 'NO_SHOW' })).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND' })
    expect((await client.booking.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe('CONFIRMED')
    expect((await listAppointments(domain.id)).map((r) => r.id).sort()).toEqual([visit.id, walkIn.id].sort())
  })
})
