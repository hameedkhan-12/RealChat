import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ client: {} }))

import { isOpenAt } from '@/server/office-hours'

const weekdays9to5 = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 }))

describe('isOpenAt', () => {
  it('uses the business timezone, not UTC', () => {
    // Monday 2026-12-14 04:30 UTC is 09:30 in Karachi (UTC+5).
    const now = new Date('2026-12-14T04:30:00Z')
    expect(isOpenAt(weekdays9to5, new Set(), 'Asia/Karachi', now)).toBe(true)
    expect(isOpenAt(weekdays9to5, new Set(), 'UTC', now)).toBe(false)
  })

  it('treats the end of an interval as closed and weekends as closed', () => {
    expect(isOpenAt(weekdays9to5, new Set(), 'UTC', new Date('2026-12-14T17:00:00Z'))).toBe(false)
    expect(isOpenAt(weekdays9to5, new Set(), 'UTC', new Date('2026-12-14T16:59:00Z'))).toBe(true)
    expect(isOpenAt(weekdays9to5, new Set(), 'UTC', new Date('2026-12-13T12:00:00Z'))).toBe(false)
  })

  it('honours closed dates in the local calendar', () => {
    // 2026-12-14 23:30 UTC is already 2026-12-15 in Karachi.
    const rules = [{ weekday: 2, startMinute: 0, endMinute: 1440 }]
    const now = new Date('2026-12-14T23:30:00Z')
    expect(isOpenAt(rules, new Set(), 'Asia/Karachi', now)).toBe(true)
    expect(isOpenAt(rules, new Set(['2026-12-15']), 'Asia/Karachi', now)).toBe(false)
  })
})
