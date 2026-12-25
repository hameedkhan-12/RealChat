/**
 * Pure availability helpers. No server/DB/React imports, so this module is safe to use
 * from client components, server actions and tests.
 *
 * Conventions: weekday 0 = Sunday ... 6 = Saturday (same as Date#getDay and the DB).
 * Times are "minutes from local midnight" (0..1440) in the tenant's timezone.
 */

export type Interval = { startMinute: number; endMinute: number }
export type RuleRow = Interval & { weekday: number }
/** weekday -> sorted intervals. Missing / empty weekday = closed that day. */
export type WeekSchedule = Record<number, Interval[]>

export type BookingSettings = {
  slotMinutes: number
  bufferMinutes: number
  minNoticeHours: number
  maxDaysAhead: number
  timezone: string
  /** Buyers may pick a video call instead of a site visit. */
  videoVisitsEnabled: boolean
  /** Fixed meeting link; empty means a WhatsApp video call. */
  videoMeetingUrl: string | null
}

/** What the availability screen loads: everything it needs in one round trip. */
export type AvailabilityPayload = {
  rules: RuleRow[]
  /** `date` is a calendar day as YYYY-MM-DD (never a timestamp, to avoid timezone drift). */
  exceptions: { id: string; date: string; closed: boolean }[]
  settings: BookingSettings
  /** False until an owner saves; the schedule shown is then the default one. */
  configured: boolean
  canEdit: boolean
}

export const MINUTES_IN_DAY = 1440
export const MAX_INTERVALS_PER_DAY = 4
export const TIME_STEP_MINUTES = 15
export const MAX_EXCEPTIONS_PER_REQUEST = 120

/** Display order: Monday first (common business-week convention). */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export const SLOT_DURATION_OPTIONS = [15, 20, 30, 45, 60, 90, 120]
export const BUFFER_OPTIONS = [0, 5, 10, 15, 30, 45, 60]
export const MIN_NOTICE_OPTIONS = [0, 1, 2, 4, 8, 12, 24, 48, 72]
export const MAX_DAYS_AHEAD_OPTIONS = [7, 14, 30, 60, 90, 180]

/**
 * Business hours used until a tenant saves their own schedule (Mon-Fri 9-5).
 * Kept here (not in slots.ts) so client code can use it without importing the DB client.
 */
export const DEFAULT_AVAILABILITY_RULES: RuleRow[] = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMinute: 9 * 60,
  endMinute: 17 * 60,
}))

/* ---------------------------------------------------------------- formatting */

/** 540 -> "9:00 AM", 0 and 1440 -> "12:00 AM" (1440 is end-of-day midnight). */
export function formatMinute(minute: number): string {
  const m = ((minute % MINUTES_IN_DAY) + MINUTES_IN_DAY) % MINUTES_IN_DAY
  const h24 = Math.floor(m / 60)
  const mm = m % 60
  const suffix = h24 >= 12 ? 'PM' : 'AM'
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h12}:${String(mm).padStart(2, '0')} ${suffix}`
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`
}

export function formatHours(minutes: number): string {
  const h = minutes / 60
  return Number.isInteger(h) ? `${h}` : h.toFixed(1)
}

export function describeIntervals(intervals: Interval[]): string {
  if (intervals.length === 0) return 'Closed'
  return intervals.map((i) => `${formatMinute(i.startMinute)} – ${formatMinute(i.endMinute)}`).join(', ')
}

/* ------------------------------------------------------------------- options */

/** Time choices for a <select>: every `step` minutes in [from, to]. */
export function timeOptions(from = 0, to = MINUTES_IN_DAY, step = TIME_STEP_MINUTES): number[] {
  const out: number[] = []
  for (let m = from; m <= to; m += step) out.push(m)
  return out
}

/** Ensure the current value is selectable even when it is off the step grid. */
export function withValue(options: number[], value: number): number[] {
  if (options.includes(value)) return options
  return [...options, value].sort((a, b) => a - b)
}

/* ---------------------------------------------------------------- validation */

export type IntervalProblem = 'BAD_RANGE' | 'END_BEFORE_START' | 'OVERLAP' | 'TOO_MANY'

export function isValidMinute(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MINUTES_IN_DAY
}

/**
 * Per-interval problem for one day (null = fine). Index-aligned with the input so the UI
 * can attach the message to the right row. Overlaps are reported on every involved row;
 * intervals that merely touch (9-12 and 12-5) are allowed and merged on save.
 */
export function intervalProblems(intervals: Interval[]): (IntervalProblem | null)[] {
  const problems: (IntervalProblem | null)[] = intervals.map((iv) => {
    if (!isValidMinute(iv.startMinute) || !isValidMinute(iv.endMinute)) return 'BAD_RANGE'
    if (iv.endMinute <= iv.startMinute) return 'END_BEFORE_START'
    return null
  })
  for (let i = 0; i < intervals.length; i++) {
    if (problems[i] === 'BAD_RANGE') continue
    for (let j = i + 1; j < intervals.length; j++) {
      if (problems[j] === 'BAD_RANGE') continue
      const a = intervals[i]
      const b = intervals[j]
      if (a.endMinute <= a.startMinute || b.endMinute <= b.startMinute) continue
      if (a.startMinute < b.endMinute && b.startMinute < a.endMinute) {
        problems[i] = problems[i] ?? 'OVERLAP'
        problems[j] = problems[j] ?? 'OVERLAP'
      }
    }
  }
  if (intervals.length > MAX_INTERVALS_PER_DAY) {
    problems[problems.length - 1] = problems[problems.length - 1] ?? 'TOO_MANY'
  }
  return problems
}

export function problemMessage(p: IntervalProblem): string {
  switch (p) {
    case 'BAD_RANGE':
      return 'Choose a valid time.'
    case 'END_BEFORE_START':
      return 'End time must be after the start time.'
    case 'OVERLAP':
      return 'This overlaps another interval on the same day.'
    case 'TOO_MANY':
      return `At most ${MAX_INTERVALS_PER_DAY} intervals per day.`
  }
}

export function weekHasProblems(week: WeekSchedule): boolean {
  return WEEKDAY_ORDER.some((d) => intervalProblems(week[d] ?? []).some((p) => p !== null))
}

/* ------------------------------------------------------------- normalisation */

/** Sort and merge overlapping/touching intervals. Assumes each interval is individually valid. */
export function normalizeIntervals(intervals: Interval[]): Interval[] {
  const sorted = intervals
    .filter((i) => isValidMinute(i.startMinute) && isValidMinute(i.endMinute) && i.endMinute > i.startMinute)
    .map((i) => ({ startMinute: i.startMinute, endMinute: i.endMinute }))
    .sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute)
  const merged: Interval[] = []
  for (const iv of sorted) {
    const last = merged[merged.length - 1]
    if (last && iv.startMinute <= last.endMinute) {
      last.endMinute = Math.max(last.endMinute, iv.endMinute)
    } else {
      merged.push({ ...iv })
    }
  }
  return merged
}

export function normalizeWeek(week: WeekSchedule): WeekSchedule {
  const out: WeekSchedule = {}
  for (let d = 0; d < 7; d++) out[d] = normalizeIntervals(week[d] ?? [])
  return out
}

export function emptyWeek(): WeekSchedule {
  const out: WeekSchedule = {}
  for (let d = 0; d < 7; d++) out[d] = []
  return out
}

export function weekFromRules(rows: RuleRow[]): WeekSchedule {
  const week = emptyWeek()
  for (const r of rows) {
    if (r.weekday < 0 || r.weekday > 6) continue
    week[r.weekday].push({ startMinute: r.startMinute, endMinute: r.endMinute })
  }
  return normalizeWeek(week)
}

/** Flatten to DB rows (normalised, ordered by weekday then start). */
export function rulesFromWeek(week: WeekSchedule): RuleRow[] {
  const rows: RuleRow[] = []
  const normalized = normalizeWeek(week)
  for (let d = 0; d < 7; d++) {
    for (const iv of normalized[d]) rows.push({ weekday: d, ...iv })
  }
  return rows
}

export function weekEquals(a: WeekSchedule, b: WeekSchedule): boolean {
  return JSON.stringify(normalizeWeek(a)) === JSON.stringify(normalizeWeek(b))
}

/* ------------------------------------------------------------------- editing */

/**
 * Default interval to append to a day: 9-5 when empty, otherwise two hours starting an
 * hour after the last interval ends. Returns null when the day has no room left.
 */
export function suggestNextInterval(intervals: Interval[]): Interval | null {
  if (intervals.length >= MAX_INTERVALS_PER_DAY) return null
  if (intervals.length === 0) return { startMinute: 9 * 60, endMinute: 17 * 60 }
  const lastEnd = Math.max(...intervals.map((i) => i.endMinute))
  const start = Math.ceil((lastEnd + 60) / TIME_STEP_MINUTES) * TIME_STEP_MINUTES
  if (start >= MINUTES_IN_DAY - TIME_STEP_MINUTES) return null
  return { startMinute: start, endMinute: Math.min(start + 120, MINUTES_IN_DAY) }
}

export function copyDayTo(week: WeekSchedule, from: number, targets: number[]): WeekSchedule {
  const source = (week[from] ?? []).map((i) => ({ ...i }))
  const next: WeekSchedule = { ...week }
  for (const t of targets) {
    if (t === from) continue
    next[t] = source.map((i) => ({ ...i }))
  }
  return next
}

/* ------------------------------------------------------------------- presets */

const h = (hours: number, minutes = 0) => hours * 60 + minutes

function buildWeek(spec: Partial<Record<number, Interval[]>>): WeekSchedule {
  const week = emptyWeek()
  for (const [day, intervals] of Object.entries(spec)) week[Number(day)] = intervals ?? []
  return week
}

export type Preset = { id: string; label: string; description: string; week: WeekSchedule }

/**
 * Starting points only; owners are expected to adjust them. Friday prayer timing in
 * particular varies by city and season.
 */
export const PRESETS: Preset[] = [
  {
    id: 'mon-fri-9-5',
    label: 'Mon–Fri, 9 AM – 5 PM',
    description: 'Standard office week',
    week: buildWeek(Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, [{ startMinute: h(9), endMinute: h(17) }]]))),
  },
  {
    id: 'mon-sat-10-7',
    label: 'Mon–Sat, 10 AM – 7 PM',
    description: 'Sales-office week with Saturdays',
    week: buildWeek(Object.fromEntries([1, 2, 3, 4, 5, 6].map((d) => [d, [{ startMinute: h(10), endMinute: h(19) }]]))),
  },
  {
    id: 'friday-break',
    label: 'Mon–Sat with Friday prayer break',
    description: 'Friday closed 12:30–2:30 PM; adjust to your local timing',
    week: buildWeek({
      1: [{ startMinute: h(9), endMinute: h(18) }],
      2: [{ startMinute: h(9), endMinute: h(18) }],
      3: [{ startMinute: h(9), endMinute: h(18) }],
      4: [{ startMinute: h(9), endMinute: h(18) }],
      5: [
        { startMinute: h(9), endMinute: h(12, 30) },
        { startMinute: h(14, 30), endMinute: h(18) },
      ],
      6: [{ startMinute: h(10), endMinute: h(15) }],
    }),
  },
  {
    id: 'sun-thu-9-5',
    label: 'Sun–Thu, 9 AM – 5 PM',
    description: 'Sunday-to-Thursday week',
    week: buildWeek(Object.fromEntries([0, 1, 2, 3, 4].map((d) => [d, [{ startMinute: h(9), endMinute: h(17) }]]))),
  },
]

/* -------------------------------------------------------------------- slots */

/**
 * Slot start/end minutes for one set of intervals. This intentionally mirrors
 * generateAvailableSlots in slots.ts: a slot fits when start + slot <= interval end, and the
 * next slot starts `slot + buffer` later. It ignores notice, bookings and holidays.
 */
export function previewSlots(intervals: Interval[], slotMinutes: number, bufferMinutes: number): Interval[] {
  const out: Interval[] = []
  if (!Number.isInteger(slotMinutes) || slotMinutes <= 0) return out
  const step = slotMinutes + Math.max(0, bufferMinutes)
  for (const iv of normalizeIntervals(intervals)) {
    for (let start = iv.startMinute; start + slotMinutes <= iv.endMinute; start += step) {
      out.push({ startMinute: start, endMinute: start + slotMinutes })
    }
  }
  return out
}

export function weekTotals(week: WeekSchedule, slotMinutes: number, bufferMinutes: number) {
  let openMinutes = 0
  let openDays = 0
  let slots = 0
  for (let d = 0; d < 7; d++) {
    const intervals = normalizeIntervals(week[d] ?? [])
    if (intervals.length === 0) continue
    openDays += 1
    openMinutes += intervals.reduce((sum, i) => sum + (i.endMinute - i.startMinute), 0)
    slots += previewSlots(intervals, slotMinutes, bufferMinutes).length
  }
  return { openMinutes, openDays, slots }
}

/** True when an interval is non-empty yet too short to hold even one slot. */
export function intervalTooShort(iv: Interval, slotMinutes: number): boolean {
  return iv.endMinute > iv.startMinute && iv.endMinute - iv.startMinute < slotMinutes
}

/* ------------------------------------------------------------ date handling */

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/

/** "2026-12-24" -> local-midnight Date. Returns null when not a real calendar date. */
export function parseYmd(value: string): Date | null {
  const m = YMD.exec(value)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const date = new Date(y, mo - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null
  return date
}

export function toYmd(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
}

export type DateRun = { start: string; end: string; days: number; ids: string[] }

/** Collapse consecutive dates into runs for compact display ("Mon 14 Dec – Fri 18 Dec"). */
export function groupConsecutiveDates(items: { id: string; date: string }[]): DateRun[] {
  const sorted = [...items].filter((i) => parseYmd(i.date)).sort((a, b) => a.date.localeCompare(b.date))
  const runs: DateRun[] = []
  for (const item of sorted) {
    const last = runs[runs.length - 1]
    if (last) {
      const prev = parseYmd(last.end)!
      const next = new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + 1)
      if (toYmd(next) === item.date) {
        last.end = item.date
        last.days += 1
        last.ids.push(item.id)
        continue
      }
    }
    runs.push({ start: item.date, end: item.date, days: 1, ids: [item.id] })
  }
  return runs
}
