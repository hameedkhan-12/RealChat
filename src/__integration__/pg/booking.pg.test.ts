import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { client } from '@/lib/prisma'
import { createSessionToken } from '@/lib/session'
import { POST } from '@/app/api/widget/booking/route'
import {
  uid,
  seedDomain,
  seedCustomer,
  seedRoom,
  seedBooking,
  cleanup,
} from './seed'

function slotAt(daysAhead = 3, hour = 10): Date {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + daysAhead)
  d.setUTCHours(hour, 0, 0, 0)
  return d
}

function plusMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000)
}

function bookingRequest(token: string, startsAt: Date, email: string) {
  return new Request('http://localhost/api/widget/booking', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      startsAt: startsAt.toISOString(),
      email,
      name: 'Test Visitor',
    }),
  })
}

async function setupBookableDomain() {
  const domain = await seedDomain()
  // Open every day so tests do not depend on the weekday the suite runs.
  await client.availabilityRule.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      domainId: domain.id,
      weekday,
      startMinute: 0,
      endMinute: 24 * 60,
    })),
  })
  const customer = await seedCustomer({ domainId: domain.id })
  const { token, hash } = createSessionToken()
  const room = await seedRoom({
    id: uid(),
    domainId: domain.id,
    customerId: customer.id,
    status: 'BOT',
    sessionTokenHash: hash,
    lastActivityAt: new Date(),
  })
  return { domain, customer, room, token }
}

describe('booking integrity (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(async () => {
    await cleanup()
  })

  it('creates one confirmed booking for a valid slot', async () => {
    const { domain, token } = await setupBookableDomain()
    const startsAt = slotAt()

    const res = await POST(bookingRequest(token, startsAt, 'valid@example.com'))

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true })
    const count = await client.booking.count({
      where: { domainId: domain.id, status: 'CONFIRMED', startsAt },
    })
    expect(count).toBe(1)
  })

  it('rejects bookings once the owner has saved a closed (empty) schedule', async () => {
    const { domain, token } = await setupBookableDomain()
    await client.availabilityRule.deleteMany({ where: { domainId: domain.id } })
    await client.domain.update({ where: { id: domain.id }, data: { availabilityConfigured: true } })

    const res = await POST(bookingRequest(token, slotAt(), 'closed@example.com'))

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({ error: 'SLOT_UNAVAILABLE' })
    expect(await client.booking.count({ where: { domainId: domain.id } })).toBe(0)
  })

  it('honours both intervals of a split day and rejects the gap between them', async () => {
    const { domain, token } = await setupBookableDomain()
    // 00:00-01:00 and 02:00-24:00 every day, leaving a 01:00-02:00 gap.
    await client.availabilityRule.deleteMany({ where: { domainId: domain.id } })
    await client.availabilityRule.createMany({
      data: [0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => [
        { domainId: domain.id, weekday, startMinute: 0, endMinute: 60 },
        { domainId: domain.id, weekday, startMinute: 120, endMinute: 24 * 60 },
      ]),
    })
    await client.domain.update({ where: { id: domain.id }, data: { availabilityConfigured: true } })

    const inGap = await POST(bookingRequest(token, slotAt(3, 1), 'gap@example.com'))
    expect(inGap.status).toBe(409)

    const inSecondInterval = await POST(bookingRequest(token, slotAt(3, 10), 'split@example.com'))
    expect(inSecondInterval.status).toBe(200)
  })

  it('rejects an overlapping confirmed booking with 409 SLOT_UNAVAILABLE', async () => {
    const { domain, token } = await setupBookableDomain()
    const startsAt = slotAt()
    await seedBooking({
      domainId: domain.id,
      startsAt,
      endsAt: plusMinutes(startsAt, 30),
      email: 'existing@example.com',
    })

    const res = await POST(bookingRequest(token, startsAt, 'second@example.com'))

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: 'SLOT_UNAVAILABLE',
    })
    const count = await client.booking.count({
      where: { domainId: domain.id, status: 'CONFIRMED' },
    })
    expect(count).toBe(1)
  })

  it('allows different domains to book the same time', async () => {
    const a = await setupBookableDomain()
    const b = await setupBookableDomain()
    const startsAt = slotAt()

    const [resA, resB] = await Promise.all([
      POST(bookingRequest(a.token, startsAt, 'a@example.com')),
      POST(bookingRequest(b.token, startsAt, 'b@example.com')),
    ])

    expect(resA.status).toBe(200)
    expect(resB.status).toBe(200)
    expect(
      await client.booking.count({
        where: { status: 'CONFIRMED', startsAt, domainId: { in: [a.domain.id, b.domain.id] } },
      })
    ).toBe(2)
  })

  it('does not let a cancelled booking block a new confirmed booking', async () => {
    const { domain, token } = await setupBookableDomain()
    const startsAt = slotAt()
    await seedBooking({
      domainId: domain.id,
      startsAt,
      endsAt: plusMinutes(startsAt, 30),
      status: 'CANCELLED',
    })

    const res = await POST(bookingRequest(token, startsAt, 'new@example.com'))

    expect(res.status).toBe(200)
  })

  it.each(['COMPLETED', 'NO_SHOW'] as const)(
    'does not let a %s booking block a new confirmed booking',
    async (status) => {
      const { domain, token } = await setupBookableDomain()
      const startsAt = slotAt()
      await seedBooking({
        domainId: domain.id,
        startsAt,
        endsAt: plusMinutes(startsAt, 30),
        status,
      })

      const res = await POST(bookingRequest(token, startsAt, 'new@example.com'))

      expect(res.status).toBe(200)
    }
  )

  it('allows adjacent bookings with half-open intervals', async () => {
    const { domain, token } = await setupBookableDomain()
    const startsAt = slotAt()
    await seedBooking({
      domainId: domain.id,
      startsAt: plusMinutes(startsAt, -30),
      endsAt: startsAt,
    })

    const res = await POST(bookingRequest(token, startsAt, 'adjacent@example.com'))

    expect(res.status).toBe(200)
  })

  it('lets exactly one of two simultaneous overlapping requests succeed', async () => {
    const { domain, token } = await setupBookableDomain()
    const startsAt = slotAt()

    const [resA, resB] = await Promise.all([
      POST(bookingRequest(token, startsAt, 'race-a@example.com')),
      POST(bookingRequest(token, startsAt, 'race-b@example.com')),
    ])

    const statuses = [resA.status, resB.status].sort()
    expect(statuses).toEqual([200, 409])

    const loser = resA.status === 409 ? resA : resB
    await expect(loser.json()).resolves.toMatchObject({
      ok: false,
      error: 'SLOT_UNAVAILABLE',
    })

    const confirmed = await client.booking.count({
      where: { domainId: domain.id, status: 'CONFIRMED', startsAt },
    })
    expect(confirmed).toBe(1)

    // The losing transaction must not leave a partial customer record.
    const losingEmail = resA.status === 409 ? 'race-a@example.com' : 'race-b@example.com'
    expect(
      await client.customer.count({
        where: { domainId: domain.id, email: losingEmail },
      })
    ).toBe(0)
  })

  it('rejects a direct overlapping insert that bypasses the API', async () => {
    const { domain } = await setupBookableDomain()
    const startsAt = slotAt()
    await seedBooking({
      domainId: domain.id,
      startsAt,
      endsAt: plusMinutes(startsAt, 30),
    })

    await expect(
      client.booking.create({
        data: {
          domainId: domain.id,
          startsAt: plusMinutes(startsAt, 15),
          endsAt: plusMinutes(startsAt, 45),
          status: 'CONFIRMED',
        },
      })
    ).rejects.toThrow(/Booking_no_overlapping_confirmed|exclusion/i)

    const rows = await client.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM pg_constraint
      WHERE conname = 'Booking_no_overlapping_confirmed'
    `
    expect(rows[0]?.count).toBe(1)
  })
})

describe('booking with what the chat already knows (real PostgreSQL)', () => {
  afterEach(async () => {
    await cleanup()
  })

  const book = (token: string, body: Record<string, unknown>) =>
    POST(
      new Request('http://localhost/api/widget/booking', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })
    )

  it('books for the chat visitor with no form when name and phone are known', async () => {
    const { domain, customer, token } = await setupBookableDomain()
    await client.customer.update({ where: { id: customer.id }, data: { name: 'Ali Raza', phone: '+923001234567' } })

    const res = await book(token, { startsAt: slotAt().toISOString() })
    expect(res.status).toBe(200)
    const booking = await client.booking.findFirstOrThrow({ where: { domainId: domain.id } })
    expect(booking).toMatchObject({ customerId: customer.id, name: 'Ali Raza', phone: '+923001234567', email: null })
    // No second customer record is created for the same visitor.
    expect(await client.customer.count({ where: { domainId: domain.id } })).toBe(1)
  })

  it('fills only the missing details and accepts a phone without an email', async () => {
    const { domain, customer, token } = await setupBookableDomain()
    await client.customer.update({ where: { id: customer.id }, data: { name: 'Sana', email: 'sana@example.com' } })

    const res = await book(token, { startsAt: slotAt(4).toISOString(), name: 'Someone Else', phone: '0300 7654321' })
    expect(res.status).toBe(200)
    const after = await client.customer.findUniqueOrThrow({ where: { id: customer.id } })
    expect(after).toMatchObject({ name: 'Sana', email: 'sana@example.com' })
    expect(after.phone).toBeTruthy()
    const booking = await client.booking.findFirstOrThrow({ where: { domainId: domain.id } })
    expect(booking).toMatchObject({ name: 'Someone Else', email: 'sana@example.com' })
  })

  it('asks for a name and a way to reach the visitor when the chat has neither', async () => {
    const { token } = await setupBookableDomain()
    const noName = await book(token, { startsAt: slotAt(5).toISOString(), phone: '03001234567' })
    expect(noName.status).toBe(400)
    await expect(noName.json()).resolves.toMatchObject({ error: 'NAME_REQUIRED' })
    const noContact = await book(token, { startsAt: slotAt(5).toISOString(), name: 'Ali' })
    expect(noContact.status).toBe(400)
    await expect(noContact.json()).resolves.toMatchObject({ error: 'CONTACT_REQUIRED' })
  })
})
