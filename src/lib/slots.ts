import type { Prisma } from '@prisma/client'
import { DEFAULT_AVAILABILITY_RULES } from '@/lib/availability'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/http'
import { emitWebhookEvent } from '@/server/webhooks/emit'
import { bookingSnapshot } from '@/server/webhooks/payloads'
import {
  getLocalDateParts,
  localToUTC,
  addMinutes,
  formatLocalTime,
} from '@/lib/timezone'

export type TimeSlot = {
  start: Date // UTC
  end: Date   // UTC
  startLocal: string // hh:mm AM/PM in tenant tz
  endLocal: string
  dateLocal: string  // YYYY-MM-DD in tenant tz
  available: boolean
}

export type AvailabilityRule = {
  weekday: number // 0 = Sunday
  startMinute: number // minutes from midnight
  endMinute: number
}

export { DEFAULT_AVAILABILITY_RULES }

export type AvailabilityException = {
  date: Date // YYYY-MM-DD in tenant tz
  closed: boolean
}

export type BookingSlotConfig = {
  slotMinutes: number
  bufferMinutes: number
  minNoticeHours: number
  maxDaysAhead: number
  timezone: string
}

type RuleReader = Pick<Prisma.TransactionClient, 'domain' | 'availabilityRule'>

/**
 * Working-hours rules for a domain. Until the owner saves a schedule
 * (availabilityConfigured = false) the default business hours apply. After that the stored
 * rules are authoritative, so an empty set genuinely means "no availability".
 */
export async function loadAvailabilityRules(db: RuleReader, domainId: string): Promise<AvailabilityRule[]> {
  // Sequential on purpose: this also runs on an interactive transaction client.
  const domain = await db.domain.findUnique({ where: { id: domainId }, select: { availabilityConfigured: true } })
  const stored = await db.availabilityRule.findMany({
    where: { domainId },
    select: { weekday: true, startMinute: true, endMinute: true },
  })
  const configured = domain?.availabilityConfigured ?? false
  if (!configured && stored.length === 0) return DEFAULT_AVAILABILITY_RULES
  return stored
}

/**
 * Generate available time slots for a domain over a date range.
 */
export async function generateAvailableSlots(
  domainId: string,
  config: BookingSlotConfig,
  fromDate: Date, // UTC
  toDate: Date,   // UTC (upper bound, inclusive)
): Promise<TimeSlot[]> {
  const {
    slotMinutes,
    bufferMinutes,
    minNoticeHours,
    maxDaysAhead,
    timezone,
  } = config

  const pad = (n: number) => n.toString().padStart(2, '0')

  const rules = await loadAvailabilityRules(client, domainId)

  // Fetch exceptions (closed dates), keyed by calendar date in the tenant's timezone.
  // @db.Date values are calendar dates; read their UTC components directly so a tenant
  // west of UTC is not off by one (P15).
  const exceptions = await client.availabilityException.findMany({
    where: { domainId },
    select: { date: true, closed: true },
  })
  const closedDates = new Set<string>()
  exceptions.forEach((e) => {
    if (e.closed) {
      closedDates.add(`${e.date.getUTCFullYear()}-${pad(e.date.getUTCMonth() + 1)}-${pad(e.date.getUTCDate())}`)
    }
  })

  // Fetch confirmed bookings in the UTC range
  const bookings = await client.booking.findMany({
    where: {
      domainId,
      status: 'CONFIRMED',
      startsAt: { gte: fromDate },
      endsAt: { lte: toDate },
    },
    select: { startsAt: true, endsAt: true },
  })
  const bookedIntervals = bookings.map((b) => ({
    start: b.startsAt.getTime(),
    end: b.endsAt.getTime(),
  }))

  const slots: TimeSlot[] = []
  const now = new Date()
  const minNoticeMs = minNoticeHours * 60 * 60 * 1000

  // Hard cap: never generate more than maxDaysAhead days, regardless of requested range.
  const maxTo = new Date(fromDate.getTime() + maxDaysAhead * 24 * 60 * 60 * 1000)
  const toBound = toDate.getTime() < maxTo.getTime() ? toDate : maxTo

  // Iterate by LOCAL date (calendar day in tenant tz), not by +24h UTC (breaks across DST, P16).
  let local = getLocalDateParts(timezone, fromDate)
  local.hour = 0
  local.minute = 0

  while (true) {
    const dateStr = `${local.year}-${pad(local.month + 1)}-${pad(local.day)}`

    // Stop once we pass the upper bound (compare local date to toBound rendered in tz)
    const toBoundLocal = getLocalDateParts(timezone, toBound)
    if (
      local.year > toBoundLocal.year ||
      (local.year === toBoundLocal.year && local.month > toBoundLocal.month) ||
      (local.year === toBoundLocal.year && local.month === toBoundLocal.month && local.day > toBoundLocal.day)
    ) {
      break
    }

    // Skip closed dates (P15)
    if (closedDates.has(dateStr)) {
      local = nextLocalDay(local)
      continue
    }

    const localWeekday = new Date(local.year, local.month, local.day).getDay()
    const dayRules = rules.filter((r) => r.weekday === localWeekday)
    if (dayRules.length === 0) {
      local = nextLocalDay(local)
      continue
    }

    for (const rule of dayRules) {
      let slotStartLocalMin = rule.startMinute
      const slotEndLocalMin = rule.endMinute

      while (slotStartLocalMin + slotMinutes <= slotEndLocalMin) {
        const slotStartUTC = localToUTC(
          timezone,
          local.year,
          local.month,
          local.day,
          Math.floor(slotStartLocalMin / 60),
          slotStartLocalMin % 60
        )
        const slotEndUTC = addMinutes(slotStartUTC, slotMinutes)

        // Min notice
        if (slotStartUTC.getTime() < now.getTime() + minNoticeMs) {
          slotStartLocalMin += slotMinutes + bufferMinutes
          continue
        }

        // Respect upper bound
        if (slotStartUTC.getTime() > toBound.getTime()) {
          slotStartLocalMin += slotMinutes + bufferMinutes
          continue
        }

        const slotStartMs = slotStartUTC.getTime()
        const slotEndMs = slotEndUTC.getTime()
        const conflict = bookedIntervals.some((b) => slotStartMs < b.end && slotEndMs > b.start)

        if (!conflict) {
          slots.push({
            start: slotStartUTC,
            end: slotEndUTC,
            startLocal: formatLocalTime(timezone, slotStartUTC),
            endLocal: formatLocalTime(timezone, slotEndUTC),
            dateLocal: dateStr,
            available: true,
          })
        }

        slotStartLocalMin += slotMinutes + bufferMinutes
      }
    }

    local = nextLocalDay(local)
  }

  return slots
}

function nextLocalDay(d: { year: number; month: number; day: number; hour: number; minute: number }) {
  const next = new Date(Date.UTC(d.year, d.month, d.day + 1))
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth(),
    day: next.getUTCDate(),
    hour: 0,
    minute: 0,
  }
}

export async function checkSlotConflict(
  domainId: string,
  startsAt: Date,
  endsAt: Date
): Promise<boolean> {
  const existing = await client.booking.findFirst({
    where: {
      domainId,
      status: 'CONFIRMED',
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt },
    },
  })
  return !!existing
}

/**
 * True when PostgreSQL rejected a write because of the booking exclusion
 * constraint (SQLSTATE 23P01). Two simultaneous conflicting inserts can also
 * deadlock inside the GiST exclusion check (40P01); PostgreSQL aborts one
 * transaction, which is the losing booking request. Prisma surfaces raw
 * database errors in `meta.database_error`, so match both shapes.
 */
export function isBookingConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as {
    code?: unknown
    message?: unknown
    meta?: Record<string, unknown>
  }
  const meta = e.meta ?? {}
  const code = typeof e.code === 'string' ? e.code : ''
  const metaCode = typeof meta.code === 'string' ? meta.code : ''
  if (code === '23P01' || metaCode === '23P01') return true
  if (code === '40P01' || metaCode === '40P01') return true

  const text = [
    code,
    metaCode,
    typeof meta.database_error === 'string' ? meta.database_error : '',
    typeof e.message === 'string' ? e.message : '',
  ].join(' ')
  return /23P01|40P01|exclusion constraint|deadlock detected|Booking_no_overlapping_confirmed/i.test(
    text
  )
}

/**
 * Authoritative slot validation. Must run inside the same transaction that
 * inserts the booking. The PostgreSQL exclusion constraint is still the final
 * concurrency guarantee; this check provides a fast, friendly rejection for
 * already-visible conflicts and validates the tenant's schedule.
 *
 * Validates:
 *   - Duration matches slotMinutes
 *   - Min notice / max days ahead
 *   - Tenant working hours (availability rules, with defaults)
 *   - Closed dates / holidays (AvailabilityException)
 *   - Existing confirmed bookings (half-open interval overlap)
 *
 * Throws HttpError on any validation failure.
 */
export async function validateBookingSlot(
  tx: Prisma.TransactionClient,
  {
    domainId,
    startsAt,
    endsAt,
    config,
  }: {
    domainId: string
    startsAt: Date
    endsAt: Date
    config: BookingSlotConfig
  }
): Promise<void> {
  const { slotMinutes, minNoticeHours, maxDaysAhead, timezone } = config

  const now = new Date()
  const minNoticeMs = minNoticeHours * 60 * 60 * 1000
  const maxDaysAheadMs = maxDaysAhead * 24 * 60 * 60 * 1000

  // Duration must match slotMinutes
  const durationMs = endsAt.getTime() - startsAt.getTime()
  if (durationMs !== slotMinutes * 60 * 1000) {
    throw new HttpError(400, 'INVALID_DURATION')
  }

  // Min notice
  if (startsAt.getTime() < now.getTime() + minNoticeMs) {
    throw new HttpError(400, 'MIN_NOTICE_REQUIRED')
  }

  // Max days ahead
  if (startsAt.getTime() > now.getTime() + maxDaysAheadMs) {
    throw new HttpError(400, 'APPOINTMENT_TOO_FAR_AHEAD')
  }

  // Working hours: the whole slot must fit inside one rule for its local day.
  const rules = await loadAvailabilityRules(tx, domainId)

  const pad = (n: number) => n.toString().padStart(2, '0')
  const localStart = getLocalDateParts(timezone, startsAt)
  const localEnd = getLocalDateParts(timezone, endsAt)
  const dateStr = `${localStart.year}-${pad(localStart.month + 1)}-${pad(localStart.day)}`
  const weekday = new Date(
    Date.UTC(localStart.year, localStart.month, localStart.day)
  ).getUTCDay()
  const startMinute = localStart.hour * 60 + localStart.minute
  const sameLocalDay =
    localStart.year === localEnd.year &&
    localStart.month === localEnd.month &&
    localStart.day === localEnd.day
  const endMinute = sameLocalDay
    ? localEnd.hour * 60 + localEnd.minute
    : localEnd.hour === 0 && localEnd.minute === 0
      ? 24 * 60
      : -1
  const withinWorkingHours =
    endMinute > startMinute &&
    rules.some(
      (rule) =>
        rule.weekday === weekday &&
        startMinute >= rule.startMinute &&
        endMinute <= rule.endMinute
    )
  if (!withinWorkingHours) throw new HttpError(409, 'SLOT_UNAVAILABLE')

  // Closed dates / holidays, keyed by calendar date in the tenant timezone.
  const exceptions = await tx.availabilityException.findMany({
    where: { domainId },
    select: { date: true, closed: true },
  })
  const closedDates = new Set<string>()
  for (const exception of exceptions) {
    if (!exception.closed) continue
    const d = exception.date
    closedDates.add(
      `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
    )
  }
  if (closedDates.has(dateStr)) throw new HttpError(409, 'SLOT_UNAVAILABLE')

  // Fast path: reject an overlap already visible in this transaction. The
  // exclusion constraint catches the race between two concurrent requests.
  const existing = await tx.booking.findFirst({
    where: {
      domainId,
      status: 'CONFIRMED',
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt },
    },
    select: { id: true },
  })
  if (existing) throw new HttpError(409, 'SLOT_UNAVAILABLE')
}

/**
 * Create a confirmed booking atomically.
 *
 * The domain config read, schedule validation, conflict check, customer
 * upsert, booking insert and conversation touch all happen in one transaction.
 * PostgreSQL's exclusion constraint is the final authority for concurrent
 * overlapping requests, so a failure rolls the whole transaction back.
 */
export async function createBookingAtomic(input: {
  domainId: string
  chatRoomId: string
  startsAt: Date
  /** Required unless `customerId` names the buyer already (a payment-plan link). */
  email?: string | null
  /** Book for this existing customer instead of finding one by email. */
  customerId?: string
  name: string
  phone?: string | null
  visitorTimezone?: string | null
  /** A video call instead of a site visit; the website must allow them. */
  mode?: 'SITE' | 'VIDEO'
  manageTokenHash: string
}) {
  return client.$transaction(async (tx) => {
    const domainConfig = await tx.domain.findUnique({
      where: { id: input.domainId },
      select: {
        slotMinutes: true,
        bufferMinutes: true,
        minNoticeHours: true,
        maxDaysAhead: true,
        timezone: true,
        notificationEmails: true,
        name: true,
        videoVisitsEnabled: true,
        videoMeetingUrl: true,
      },
    })
    if (!domainConfig) throw new HttpError(404, 'DOMAIN_NOT_FOUND')
    const video = input.mode === 'VIDEO'
    if (video && !domainConfig.videoVisitsEnabled) throw new HttpError(400, 'VIDEO_VISITS_OFF')

    const endsAt = new Date(
      input.startsAt.getTime() + domainConfig.slotMinutes * 60 * 1000
    )

    await validateBookingSlot(tx, {
      domainId: input.domainId,
      startsAt: input.startsAt,
      endsAt,
      config: domainConfig,
    })

    let customer = input.customerId
      ? await tx.customer.findFirst({ where: { id: input.customerId, domainId: input.domainId } })
      : input.email
        ? await tx.customer.findFirst({ where: { domainId: input.domainId, email: input.email } })
        : null
    if (!customer && !input.email) throw new HttpError(400, 'EMAIL_REQUIRED')
    if (customer && input.customerId) {
      // Fill in what the customer record lacks; never overwrite known details.
      const fill = {
        ...(!customer.name && input.name ? { name: input.name } : {}),
        ...(!customer.email && input.email ? { email: input.email } : {}),
        ...(!customer.phone && input.phone ? { phone: input.phone } : {}),
      }
      if (Object.keys(fill).length) customer = await tx.customer.update({ where: { id: customer.id }, data: fill })
    }
    if (!customer) {
      customer = await tx.customer.create({
        data: {
          domainId: input.domainId,
          email: input.email,
          name: input.name,
        },
      })
    }

    const booking = await tx.booking.create({
      data: {
        domainId: input.domainId,
        customerId: customer.id,
        email: input.email ?? customer.email ?? null,
        name: input.name,
        phone: input.phone ?? customer.phone ?? null,
        visitorTimezone: input.visitorTimezone ?? null,
        mode: video ? 'VIDEO' : 'SITE',
        meetingUrl: video ? domainConfig.videoMeetingUrl : null,
        startsAt: input.startsAt,
        endsAt,
        status: 'CONFIRMED',
        manageTokenHash: input.manageTokenHash,
      },
    })

    await tx.chatRoom.update({
      where: { id: input.chatRoomId },
      data: { lastActivityAt: new Date() },
    })

    await emitWebhookEvent(tx, {
      domainId: input.domainId,
      type: 'booking.created',
      occurrenceKey: booking.id,
      build: async () => {
        const snapshot = await bookingSnapshot(tx, booking.id)
        const lead = await tx.lead.findUnique({ where: { roomId: input.chatRoomId }, select: { id: true } })
        return snapshot && { ...snapshot, conversationId: input.chatRoomId, leadId: lead?.id ?? null }
      },
    })

    return { booking, customer, domainConfig, endsAt }
  })
}

