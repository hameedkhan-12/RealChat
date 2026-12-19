import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ client: {} }))
vi.mock('@/server/communications/delivery-store', () => ({ enqueueDelivery: vi.fn() }))

const { reportWeek } = await import('../weekly')
const { median, previousPeriod } = await import('../sales')

describe('weekly report timing', () => {
  it('reports the finished Monday–Sunday week, on Monday from 9 am office time', () => {
    // Monday 14 Dec 2026, 09:05 in Karachi (UTC+5).
    expect(reportWeek(new Date('2026-12-14T04:05:00Z'), 'Asia/Karachi')).toEqual({ from: '2026-12-07', to: '2026-12-13' })
    // 08:55: too early.
    expect(reportWeek(new Date('2026-12-14T03:55:00Z'), 'Asia/Karachi')).toBeNull()
    // Sunday evening in Karachi is already Monday in Auckland.
    expect(reportWeek(new Date('2026-12-13T21:00:00Z'), 'Pacific/Auckland')).toEqual({ from: '2026-12-07', to: '2026-12-13' })
    expect(reportWeek(new Date('2026-12-15T05:00:00Z'), 'Asia/Karachi')).toBeNull()
  })

  it('crosses month and year ends', () => {
    expect(reportWeek(new Date('2027-01-04T05:00:00Z'), 'Asia/Karachi')).toEqual({ from: '2026-12-28', to: '2027-01-03' })
  })
})

describe('report helpers', () => {
  it('median', () => {
    expect(median([])).toBeNull()
    expect(median([9, 1, 5])).toBe(5)
    expect(median([4, 1, 3, 2])).toBe(2.5)
  })
  it('previous period has the same length and ends where this one starts', () => {
    const p = previousPeriod(new Date('2026-12-07T00:00:00Z'), new Date('2026-12-14T00:00:00Z'))
    expect(p).toEqual({ from: new Date('2026-11-30T00:00:00Z'), to: new Date('2026-12-07T00:00:00Z') })
  })
})
