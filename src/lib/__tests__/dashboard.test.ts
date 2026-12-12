import { describe, it, expect } from 'vitest'
import {
  buildBreakdown,
  buildLeadStageRows,
  formatBookingTime,
  greetingForHour,
  initials,
  timeAgo,
} from '@/lib/dashboard'

describe('buildBreakdown', () => {
  it('derives assistant-handled conversations so segments add up to the total', () => {
    const segments = buildBreakdown({ total: 100, live: 10, waitingAgent: 5, closed: 25 })
    expect(segments.map((s) => [s.key, s.count])).toEqual([
      ['bot', 60],
      ['waiting', 5],
      ['live', 10],
      ['closed', 25],
    ])
    expect(segments.reduce((sum, s) => sum + s.count, 0)).toBe(100)
    expect(segments[0].percent).toBe(60)
  })

  it('handles empty and inconsistent input without negatives or NaN', () => {
    expect(buildBreakdown(null).every((s) => s.count === 0 && s.percent === 0)).toBe(true)
    const odd = buildBreakdown({ total: 3, live: 5, waitingAgent: 0, closed: 0 })
    expect(odd.find((s) => s.key === 'bot')!.count).toBe(0)
  })
})

describe('timeAgo', () => {
  const now = new Date('2026-12-10T12:00:00Z')
  it('formats relative times', () => {
    expect(timeAgo('2026-12-10T11:59:50Z', now)).toBe('just now')
    expect(timeAgo('2026-12-10T11:30:00Z', now)).toBe('30 min ago')
    expect(timeAgo('2026-12-10T07:00:00Z', now)).toBe('5 hr ago')
    expect(timeAgo('2026-12-09T08:00:00Z', now)).toBe('1 day ago')
    expect(timeAgo('2026-12-07T12:00:00Z', now)).toBe('3 days ago')
  })
  it('returns an empty string for invalid dates', () => {
    expect(timeAgo('nope', now)).toBe('')
  })
})

describe('formatBookingTime', () => {
  it('renders in the tenant timezone', () => {
    const karachi = formatBookingTime('2026-12-14T04:00:00Z', 'Asia/Karachi')
    expect(karachi).toContain('9:00')
    expect(karachi.toLowerCase()).toContain('am')
  })
  it('falls back to UTC for an unknown timezone', () => {
    expect(formatBookingTime('2026-12-14T04:00:00Z', 'Mars/Base')).toContain('4:00')
  })
})

describe('small helpers', () => {
  it('greets by hour', () => {
    expect(greetingForHour(3)).toBe('Working late')
    expect(greetingForHour(9)).toBe('Good morning')
    expect(greetingForHour(14)).toBe('Good afternoon')
    expect(greetingForHour(20)).toBe('Good evening')
  })
  it('builds initials', () => {
    expect(initials('Hameed Khan')).toBe('HK')
    expect(initials('  ali ')).toBe('A')
    expect(initials('')).toBe('?')
  })
})

describe('buildLeadStageRows', () => {
  it('scales bars relative to the largest stage and keeps small counts visible', () => {
    const { rows, total } = buildLeadStageRows({ NEW: 40, QUALIFIED: 10, LOST: 1 })
    expect(total).toBe(51)
    expect(rows.find((r) => r.status === 'NEW')!.width).toBe(100)
    expect(rows.find((r) => r.status === 'QUALIFIED')!.width).toBe(25)
    expect(rows.find((r) => r.status === 'LOST')!.width).toBe(6)
    expect(rows.find((r) => r.status === 'CONTACTED')!.width).toBe(0)
  })
  it('handles no leads', () => {
    const { rows, total } = buildLeadStageRows({})
    expect(total).toBe(0)
    expect(rows.every((r) => r.width === 0)).toBe(true)
  })
})
