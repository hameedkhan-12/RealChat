/** Customer messages go out only in the daytime, office time. */
export const SEND_FROM_HOUR = 10
export const SEND_UNTIL_HOUR = 20

/** Calendar date (YYYY-MM-DD) and hour of an instant in a timezone. */
export function localParts(at: Date, timezone: string): { date: string; hour: number; minute: number } {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at)
  } catch {
    return localParts(at, 'UTC')
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')), minute: Number(get('minute')) }
}

/** The UTC instant of a wall-clock time (date + hour) in a timezone. */
export function zonedTime(date: string, hour: number, timezone: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  const guess = new Date(Date.UTC(y, m - 1, d, hour))
  const seen = localParts(guess, timezone)
  const [sy, sm, sd] = seen.date.split('-').map(Number)
  // Offset between what the guess shows in the zone and the wanted wall time.
  const shownAsUtc = Date.UTC(sy, sm - 1, sd, seen.hour, seen.minute)
  return new Date(guess.getTime() - (shownAsUtc - guess.getTime()))
}

const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** `at` if it is daytime in the office, otherwise the next 10:00 there. */
export function nextDaytime(at: Date, timezone: string): Date {
  const { date, hour } = localParts(at, timezone)
  if (hour >= SEND_FROM_HOUR && hour < SEND_UNTIL_HOUR) return at
  return zonedTime(hour < SEND_FROM_HOUR ? date : addDays(date, 1), SEND_FROM_HOUR, timezone)
}

/** "Tue 16 Dec, 3:00 pm" in the office timezone. */
export function formatVisitTime(at: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(at)
  } catch {
    return at.toISOString()
  }
}
