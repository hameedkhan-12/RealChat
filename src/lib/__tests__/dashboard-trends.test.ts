import { describe, it, expect } from 'vitest'
import { buildTrends, describeChange, localDayKeys, niceMax, percentChange, weekTrend, zonedMidnight } from '@/lib/dashboard-trends'

describe('dashboard trends helpers', () => {
  it('lists local days, oldest first, across a month end', () => {
    const now = new Date('2026-12-31T20:00:00Z') // 1 Jan 01:00 in Karachi
    expect(localDayKeys(now, 'Asia/Karachi', 3)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01'])
    expect(localDayKeys(now, 'UTC', 2)).toEqual(['2026-12-30', '2026-12-31'])
    expect(localDayKeys(now, 'Not/AZone', 1)).toEqual(['2026-12-31'])
  })

  it('finds local midnight as a UTC instant, including across DST', () => {
    expect(zonedMidnight('2026-12-19', 'Asia/Karachi').toISOString()).toBe('2026-12-18T19:00:00.000Z')
    expect(zonedMidnight('2026-03-29', 'Europe/London').toISOString()).toBe('2026-03-29T00:00:00.000Z')
    expect(zonedMidnight('2026-07-01', 'Europe/London').toISOString()).toBe('2026-06-30T23:00:00.000Z')
    expect(zonedMidnight('2026-07-01', 'Bad/Zone').toISOString()).toBe('2026-07-01T00:00:00.000Z')
  })

  it('zero-fills rows into per-metric series and ignores days outside the window', () => {
    const t = buildTrends(
      [
        { metric: 'leads', channel: 'WHATSAPP', day: '2026-12-19', count: 2 },
        { metric: 'leads', channel: 'WIDGET', day: '2026-12-18', count: 1 },
        { metric: 'leads', channel: 'WIDGET', day: '2026-01-01', count: 9 },
      ],
      ['2026-12-18', '2026-12-19'],
      'UTC'
    )
    expect(t.series.leads).toEqual([
      { day: '2026-12-18', WIDGET: 1, WHATSAPP: 0 },
      { day: '2026-12-19', WIDGET: 0, WHATSAPP: 2 },
    ])
    expect(t.series.visits.every((d) => d.WIDGET === 0 && d.WHATSAPP === 0)).toBe(true)
  })

  it('compares the last 7 days with the 7 before', () => {
    const days = Array.from({ length: 14 }, (_, i) => ({ day: `d${i}`, WIDGET: i < 7 ? 1 : 2, WHATSAPP: 0 }))
    expect(weekTrend(days)).toEqual({ value: 14, previous: 7, change: 100, spark: days.map((d) => d.WIDGET) })
    expect(percentChange(3, 0)).toBeNull()
    expect(describeChange({ value: 3, previous: 0, change: null })).toBe('None the week before')
    expect(describeChange({ value: 0, previous: 0, change: null })).toBe('No activity yet')
    expect(describeChange({ value: 5, previous: 10, change: -50 })).toBe('-50% vs the week before')
    expect(describeChange({ value: 5, previous: 5, change: 0 })).toBe('Same as the week before')
  })

  it('rounds axis maxima to friendly numbers', () => {
    expect([0, 3, 7, 12, 23, 180, 999].map(niceMax)).toEqual([4, 4, 10, 20, 25, 200, 1000])
  })
})
