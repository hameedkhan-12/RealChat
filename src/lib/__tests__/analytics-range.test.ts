import { describe, expect, it } from 'vitest'
import { resolveAnalyticsRange } from '@/lib/analytics-range'

const now = new Date('2026-03-15T12:00:00.000Z')

describe('resolveAnalyticsRange', () => {
  it('resolves today in the workspace timezone to UTC instants', () => {
    const range = resolveAnalyticsRange({
      preset: 'today',
      timezone: 'America/New_York',
      now,
    })
    expect(range.from.toISOString()).toBe('2026-03-15T04:00:00.000Z')
    expect(range.to.toISOString()).toBe('2026-03-16T04:00:00.000Z')
  })

  it('resolves the last 7 local days as a half-open interval', () => {
    const range = resolveAnalyticsRange({
      preset: 'last7',
      timezone: 'UTC',
      now,
    })
    expect(range.from.toISOString()).toBe('2026-03-09T00:00:00.000Z')
    expect(range.to.toISOString()).toBe('2026-03-16T00:00:00.000Z')
  })

  it('resolves this month from the first local day', () => {
    const range = resolveAnalyticsRange({
      preset: 'month',
      timezone: 'Asia/Dubai',
      now,
    })
    expect(range.from.toISOString()).toBe('2026-02-28T20:00:00.000Z')
    expect(range.to.toISOString()).toBe('2026-03-15T20:00:00.000Z')
  })

  it('accepts a custom inclusive date range and returns exclusive end', () => {
    const range = resolveAnalyticsRange({
      preset: 'custom',
      timezone: 'UTC',
      from: '2026-03-01',
      to: '2026-03-03',
      now,
    })
    expect(range.from.toISOString()).toBe('2026-03-01T00:00:00.000Z')
    expect(range.to.toISOString()).toBe('2026-03-04T00:00:00.000Z')
  })

  it('rejects invalid custom ranges and timezones', () => {
    expect(() =>
      resolveAnalyticsRange({ preset: 'custom', timezone: 'UTC', from: '2026-03-05', to: '2026-03-01' })
    ).toThrow('INVALID_DATE_RANGE')
    expect(() =>
      resolveAnalyticsRange({ preset: 'custom', timezone: 'UTC', from: '2026-02-30', to: '2026-03-01' })
    ).toThrow('INVALID_DATE_RANGE')
    expect(() => resolveAnalyticsRange({ preset: 'today', timezone: 'Mars/Olympus' })).toThrow(
      'INVALID_TIMEZONE'
    )
  })
})
