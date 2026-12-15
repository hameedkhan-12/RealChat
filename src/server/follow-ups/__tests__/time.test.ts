import { describe, it, expect } from 'vitest'
import { localParts, nextDaytime, zonedTime } from '@/server/follow-ups/time'

describe('follow-up timing', () => {
  it('converts wall-clock time in Karachi (UTC+5)', () => {
    expect(zonedTime('2026-12-15', 10, 'Asia/Karachi').toISOString()).toBe('2026-12-15T05:00:00.000Z')
    expect(localParts(new Date('2026-12-15T19:30:00Z'), 'Asia/Karachi')).toEqual({ date: '2026-12-16', hour: 0, minute: 30 })
  })

  it('keeps daytime and moves night to the next 10:00 office time', () => {
    const tz = 'Asia/Karachi'
    const noon = new Date('2026-12-15T07:00:00Z') // 12:00 PKT
    expect(nextDaytime(noon, tz)).toEqual(noon)
    expect(nextDaytime(new Date('2026-12-15T16:00:00Z'), tz).toISOString()).toBe('2026-12-16T05:00:00.000Z') // 21:00 → next 10:00
    expect(nextDaytime(new Date('2026-12-15T01:00:00Z'), tz).toISOString()).toBe('2026-12-15T05:00:00.000Z') // 06:00 → 10:00
  })

  it('handles DST zones', () => {
    expect(zonedTime('2026-07-01', 10, 'Europe/London').toISOString()).toBe('2026-07-01T09:00:00.000Z')
    expect(zonedTime('2026-12-01', 10, 'Europe/London').toISOString()).toBe('2026-12-01T10:00:00.000Z')
  })
})
