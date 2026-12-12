/**
 * Reporting date ranges. All boundaries are converted from the company's
 * timezone to UTC instants; callers use a half-open interval [from, to).
 */

export type AnalyticsPreset = 'today' | 'last7' | 'last30' | 'month' | 'custom'

export type AnalyticsRange = {
  preset: AnalyticsPreset
  from: Date
  to: Date
  timezone: string
  label: string
}

const MAX_RANGE_DAYS = 400

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number }

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    formatterCache.set(timeZone, formatter)
  }
  return formatter
}

export function isValidTimezone(timeZone: string): boolean {
  try {
    formatterFor(timeZone).format(new Date())
    return true
  } catch {
    return false
  }
}

export function localParts(date: Date, timeZone: string): LocalParts {
  const parts = formatterFor(timeZone).formatToParts(date)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  }
}

/** Convert a wall-clock time in `timeZone` to the corresponding UTC instant. */
export function zonedTimeToUtc(parts: LocalParts, timeZone: string): Date {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
  let guess = target
  for (let i = 0; i < 4; i += 1) {
    const observed = localParts(new Date(guess), timeZone)
    const observedAsUtc = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute
    )
    const diff = target - observedAsUtc
    if (diff === 0) break
    guess += diff
  }
  return new Date(guess)
}

function startOfDay(year: number, month: number, day: number, timeZone: string): Date {
  return zonedTimeToUtc({ year, month, day, hour: 0, minute: 0 }, timeZone)
}

function shiftDay(year: number, month: number, day: number, delta: number) {
  // Date.UTC normalizes month/day overflow (including month boundaries).
  const d = new Date(Date.UTC(year, month - 1, day + delta))
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

function parseDate(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

export function resolveAnalyticsRange(input: {
  preset: AnalyticsPreset
  timezone: string
  from?: string
  to?: string
  now?: Date
}): AnalyticsRange {
  const timeZone = input.timezone || 'UTC'
  if (!isValidTimezone(timeZone)) throw new RangeError('INVALID_TIMEZONE')

  const now = input.now ?? new Date()
  const current = localParts(now, timeZone)

  if (input.preset === 'custom') {
    if (!input.from || !input.to) throw new RangeError('CUSTOM_RANGE_REQUIRED')
    const fromDay = parseDate(input.from)
    const toDay = parseDate(input.to)
    if (!fromDay || !toDay) throw new RangeError('INVALID_DATE_RANGE')

    const from = startOfDay(fromDay.year, fromDay.month, fromDay.day, timeZone)
    const afterTo = shiftDay(toDay.year, toDay.month, toDay.day, 1)
    const to = startOfDay(afterTo.year, afterTo.month, afterTo.day, timeZone)
    if (to.getTime() <= from.getTime()) throw new RangeError('INVALID_DATE_RANGE')
    if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) {
      throw new RangeError('DATE_RANGE_TOO_LARGE')
    }
    return { preset: 'custom', from, to, timezone: timeZone, label: `${input.from} to ${input.to}` }
  }

  const tomorrow = shiftDay(current.year, current.month, current.day, 1)
  const to = startOfDay(tomorrow.year, tomorrow.month, tomorrow.day, timeZone)

  if (input.preset === 'today') {
    return {
      preset: 'today',
      from: startOfDay(current.year, current.month, current.day, timeZone),
      to,
      timezone: timeZone,
      label: 'Today',
    }
  }

  if (input.preset === 'last7' || input.preset === 'last30') {
    const days = input.preset === 'last7' ? 7 : 30
    const start = shiftDay(current.year, current.month, current.day, -(days - 1))
    return {
      preset: input.preset,
      from: startOfDay(start.year, start.month, start.day, timeZone),
      to,
      timezone: timeZone,
      label: input.preset === 'last7' ? 'Last 7 days' : 'Last 30 days',
    }
  }

  // "This month" runs from the first of the local month through today.
  return {
    preset: 'month',
    from: startOfDay(current.year, current.month, 1, timeZone),
    to,
    timezone: timeZone,
    label: 'This month',
  }
}
