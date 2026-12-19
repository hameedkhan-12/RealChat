import { describe, it, expect } from 'vitest'
import { clockTime, dayKey, dayLabel, dueText, shortDate } from '@/lib/chat-time'

const TZ = 'Asia/Karachi'
const NOW = new Date('2026-12-19T09:00:00Z') // 2:00 pm Saturday in Karachi

describe('inbox times in the website timezone', () => {
  it('formats clock times and dates in that zone', () => {
    expect(clockTime('2026-12-19T12:30:00Z', TZ)).toBe('5:30 pm')
    expect(shortDate('2026-12-18T20:00:00Z', TZ)).toBe('19 Dec')
    expect(dayKey('2026-12-18T20:00:00Z', TZ)).toBe('2026-12-19')
    expect(clockTime('2026-12-19T12:30:00Z', 'Not/AZone')).toBe('12:30 pm')
  })

  it('labels message days relative to today', () => {
    expect(dayLabel('2026-12-18T19:30:00Z', NOW, TZ)).toBe('Today') // 00:30 on the 19th locally
    expect(dayLabel('2026-12-18T18:30:00Z', NOW, TZ)).toBe('Yesterday')
    expect(dayLabel('2026-12-15T09:00:00Z', NOW, TZ)).toBe('Tuesday')
    expect(dayLabel('2026-11-01T09:00:00Z', NOW, TZ)).toBe('1 Nov 2026')
  })

  it('describes when a follow-up is due', () => {
    expect(dueText('2026-12-19T12:00:00Z', NOW, TZ)).toBe('Today 5:00 pm')
    expect(dueText('2026-12-20T05:00:00Z', NOW, TZ)).toBe('Tomorrow 10:00 am')
    expect(dueText('2026-12-18T04:00:00Z', NOW, TZ)).toBe('Yesterday 9:00 am')
    expect(dueText('2026-12-22T04:00:00Z', NOW, TZ)).toBe('Tue 22 Dec, 9:00 am')
  })
})
