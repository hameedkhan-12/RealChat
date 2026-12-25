import { describe, it, expect } from 'vitest'
import { outcomesFor, splitAppointments, type AppointmentRow } from '@/lib/appointments'

const TZ = 'Asia/Karachi'
const NOW = new Date('2026-12-20T09:00:00Z') // 2 pm in Karachi

const row = (id: string, startsAt: string, status: AppointmentRow['status'] = 'CONFIRMED'): AppointmentRow => ({
  id,
  name: id,
  email: null,
  phone: null,
  startsAt,
  endsAt: startsAt,
  status,
  notes: null,
  agent: null,
  customerId: null,
  lead: null,
  video: false,
  meetingUrl: null,
  visitorTimezone: null,
})

describe('appointments', () => {
  it('only offers visited and no-show once the visit has started', () => {
    expect(outcomesFor(row('a', '2026-12-20T10:00:00Z'), NOW)).toEqual(['CANCELLED'])
    expect(outcomesFor(row('a', '2026-12-20T08:00:00Z'), NOW)).toEqual(['COMPLETED', 'NO_SHOW', 'CANCELLED'])
    expect(outcomesFor(row('a', '2026-12-20T08:00:00Z', 'COMPLETED'), NOW)).toEqual(['NO_SHOW'])
    expect(outcomesFor(row('a', '2026-12-20T08:00:00Z', 'NO_SHOW'), NOW)).toEqual(['COMPLETED'])
    expect(outcomesFor(row('a', '2026-12-20T08:00:00Z', 'CANCELLED'), NOW)).toEqual([])
  })

  it('splits visits into needs an outcome, today, coming up and past', () => {
    const s = splitAppointments(
      [
        row('later-today', '2026-12-20T13:00:00Z'), // 6 pm today in Karachi
        row('tomorrow-early', '2026-12-20T19:30:00Z'), // 0:30 am tomorrow in Karachi
        row('this-morning', '2026-12-20T05:00:00Z'),
        row('last-week', '2026-12-13T05:00:00Z'),
        row('visited', '2026-12-19T05:00:00Z', 'COMPLETED'),
        row('cancelled', '2026-12-25T05:00:00Z', 'CANCELLED'),
        row('soon-today', '2026-12-20T10:00:00Z'),
      ],
      NOW,
      TZ,
    )
    const ids = (rows: AppointmentRow[]) => rows.map((r) => r.id)
    expect(ids(s.needsOutcome)).toEqual(['this-morning', 'last-week'])
    expect(ids(s.today)).toEqual(['soon-today', 'later-today'])
    expect(ids(s.upcoming)).toEqual(['tomorrow-early'])
    expect(ids(s.past)).toEqual(['cancelled', 'visited'])
  })
})
