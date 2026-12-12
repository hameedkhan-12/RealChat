import { describe, it, expect } from 'vitest'
import {
  copyDayTo,
  emptyWeek,
  formatMinute,
  groupConsecutiveDates,
  intervalProblems,
  intervalTooShort,
  normalizeIntervals,
  parseYmd,
  previewSlots,
  rulesFromWeek,
  suggestNextInterval,
  weekFromRules,
  weekTotals,
  PRESETS,
} from '@/lib/availability'
import { ExceptionDatesSchema, SaveAvailabilitySchema } from '@/lib/availability-schema'

describe('formatMinute', () => {
  it('formats 12-hour times', () => {
    expect(formatMinute(0)).toBe('12:00 AM')
    expect(formatMinute(540)).toBe('9:00 AM')
    expect(formatMinute(750)).toBe('12:30 PM')
    expect(formatMinute(1020)).toBe('5:00 PM')
    expect(formatMinute(1440)).toBe('12:00 AM')
  })
})

describe('intervalProblems', () => {
  it('accepts a normal day and a split day', () => {
    expect(intervalProblems([{ startMinute: 540, endMinute: 1020 }])).toEqual([null])
    expect(
      intervalProblems([
        { startMinute: 540, endMinute: 750 },
        { startMinute: 870, endMinute: 1080 },
      ])
    ).toEqual([null, null])
  })

  it('allows touching intervals', () => {
    expect(
      intervalProblems([
        { startMinute: 540, endMinute: 720 },
        { startMinute: 720, endMinute: 1020 },
      ])
    ).toEqual([null, null])
  })

  it('flags end <= start', () => {
    expect(intervalProblems([{ startMinute: 600, endMinute: 600 }])).toEqual(['END_BEFORE_START'])
    expect(intervalProblems([{ startMinute: 700, endMinute: 600 }])).toEqual(['END_BEFORE_START'])
  })

  it('flags overlaps on both rows', () => {
    expect(
      intervalProblems([
        { startMinute: 540, endMinute: 780 },
        { startMinute: 720, endMinute: 1020 },
      ])
    ).toEqual(['OVERLAP', 'OVERLAP'])
  })

  it('flags out-of-range values', () => {
    expect(intervalProblems([{ startMinute: -5, endMinute: 600 }])).toEqual(['BAD_RANGE'])
    expect(intervalProblems([{ startMinute: 0, endMinute: 1441 }])).toEqual(['BAD_RANGE'])
  })
})

describe('normalizeIntervals', () => {
  it('sorts and merges touching / overlapping intervals', () => {
    expect(
      normalizeIntervals([
        { startMinute: 720, endMinute: 1020 },
        { startMinute: 540, endMinute: 720 },
      ])
    ).toEqual([{ startMinute: 540, endMinute: 1020 }])
  })

  it('drops invalid intervals', () => {
    expect(normalizeIntervals([{ startMinute: 600, endMinute: 600 }])).toEqual([])
  })
})

describe('previewSlots (mirrors the booking engine)', () => {
  it('fills an 8h day with 30-minute slots', () => {
    const slots = previewSlots([{ startMinute: 540, endMinute: 1020 }], 30, 0)
    expect(slots).toHaveLength(16)
    expect(slots[0]).toEqual({ startMinute: 540, endMinute: 570 })
    expect(slots[15].endMinute).toBe(1020)
  })

  it('spaces slots by length + buffer and never overruns the interval', () => {
    const slots = previewSlots([{ startMinute: 540, endMinute: 1020 }], 30, 10)
    expect(slots[1].startMinute - slots[0].startMinute).toBe(40)
    expect(slots).toHaveLength(12)
    expect(slots[slots.length - 1].endMinute).toBeLessThanOrEqual(1020)
  })

  it('restarts the grid after a break', () => {
    const slots = previewSlots(
      [
        { startMinute: 540, endMinute: 750 },
        { startMinute: 870, endMinute: 960 },
      ],
      60,
      0
    )
    expect(slots.map((s) => s.startMinute)).toEqual([540, 600, 660, 870])
  })

  it('returns nothing when the interval is shorter than a slot', () => {
    expect(previewSlots([{ startMinute: 540, endMinute: 560 }], 30, 0)).toEqual([])
    expect(intervalTooShort({ startMinute: 540, endMinute: 560 }, 30)).toBe(true)
  })
})

describe('week helpers', () => {
  it('round-trips rules and merges touching intervals', () => {
    const week = weekFromRules([
      { weekday: 1, startMinute: 540, endMinute: 720 },
      { weekday: 1, startMinute: 720, endMinute: 1020 },
      { weekday: 5, startMinute: 600, endMinute: 660 },
    ])
    expect(rulesFromWeek(week)).toEqual([
      { weekday: 1, startMinute: 540, endMinute: 1020 },
      { weekday: 5, startMinute: 600, endMinute: 660 },
    ])
  })

  it('copies a day to other days without touching the source', () => {
    const week = emptyWeek()
    week[1] = [{ startMinute: 540, endMinute: 1020 }]
    const next = copyDayTo(week, 1, [2, 3, 1])
    expect(next[2]).toEqual(week[1])
    expect(next[3]).toEqual(week[1])
    expect(next[2]).not.toBe(week[1])
    expect(next[4]).toEqual([])
  })

  it('suggests a sensible next interval', () => {
    expect(suggestNextInterval([])).toEqual({ startMinute: 540, endMinute: 1020 })
    expect(suggestNextInterval([{ startMinute: 540, endMinute: 720 }])).toEqual({ startMinute: 780, endMinute: 900 })
    expect(suggestNextInterval([{ startMinute: 0, endMinute: 1440 }])).toBeNull()
  })

  it('totals open days, hours and slots', () => {
    const week = emptyWeek()
    week[1] = [{ startMinute: 540, endMinute: 1020 }]
    week[2] = [{ startMinute: 540, endMinute: 600 }]
    expect(weekTotals(week, 30, 0)).toEqual({ openMinutes: 540, openDays: 2, slots: 18 })
  })

  it('ships valid presets', () => {
    for (const preset of PRESETS) {
      for (let d = 0; d < 7; d++) {
        expect(intervalProblems(preset.week[d] ?? []).every((p) => p === null)).toBe(true)
      }
    }
  })
})

describe('dates', () => {
  it('parses real calendar dates only', () => {
    expect(parseYmd('2026-12-24')).not.toBeNull()
    expect(parseYmd('2026-02-30')).toBeNull()
    expect(parseYmd('24/12/2026')).toBeNull()
  })

  it('groups consecutive dates across month boundaries', () => {
    const runs = groupConsecutiveDates([
      { id: 'c', date: '2026-12-31' },
      { id: 'a', date: '2026-12-30' },
      { id: 'd', date: '2027-01-01' },
      { id: 'e', date: '2027-01-05' },
    ])
    expect(runs).toEqual([
      { start: '2026-12-30', end: '2027-01-01', days: 3, ids: ['a', 'c', 'd'] },
      { start: '2027-01-05', end: '2027-01-05', days: 1, ids: ['e'] },
    ])
  })
})

describe('SaveAvailabilitySchema', () => {
  const settings = { slotMinutes: 30, bufferMinutes: 0, minNoticeHours: 2, maxDaysAhead: 30, timezone: 'Asia/Karachi' }

  it('accepts a split-shift day and an all-closed week', () => {
    expect(
      SaveAvailabilitySchema.safeParse({
        settings,
        days: [{ weekday: 5, intervals: [{ startMinute: 540, endMinute: 750 }, { startMinute: 870, endMinute: 1080 }] }],
      }).success
    ).toBe(true)
    expect(SaveAvailabilitySchema.safeParse({ settings, days: [] }).success).toBe(true)
  })

  it('rejects overlaps, duplicate weekdays, bad timezone and odd slot lengths', () => {
    const overlap = { weekday: 1, intervals: [{ startMinute: 540, endMinute: 780 }, { startMinute: 720, endMinute: 900 }] }
    expect(SaveAvailabilitySchema.safeParse({ settings, days: [overlap] }).success).toBe(false)
    const day = { weekday: 1, intervals: [{ startMinute: 540, endMinute: 600 }] }
    expect(SaveAvailabilitySchema.safeParse({ settings, days: [day, day] }).success).toBe(false)
    expect(SaveAvailabilitySchema.safeParse({ settings: { ...settings, timezone: 'Mars/Base' }, days: [] }).success).toBe(false)
    expect(SaveAvailabilitySchema.safeParse({ settings: { ...settings, slotMinutes: 32 }, days: [] }).success).toBe(false)
  })

  it('validates exception dates', () => {
    expect(ExceptionDatesSchema.safeParse(['2026-12-25']).success).toBe(true)
    expect(ExceptionDatesSchema.safeParse(['2026-13-01']).success).toBe(false)
    expect(ExceptionDatesSchema.safeParse([]).success).toBe(false)
  })
})
