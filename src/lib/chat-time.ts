/**
 * Dates for the inbox, shown in the website's timezone so the server render
 * and the browser agree whatever zone the agent's computer is in.
 */

function fmt(date: Date, timeZone: string, options: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone }).format(date)
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date)
  }
}

/** "5:30 pm". */
export const clockTime = (date: Date | string, timeZone: string) => fmt(new Date(date), timeZone, { hour: 'numeric', minute: '2-digit', hour12: true })

/** "14 Dec". */
export const shortDate = (date: Date | string, timeZone: string) => fmt(new Date(date), timeZone, { day: 'numeric', month: 'short' })

/** Local calendar day as YYYY-MM-DD. */
export const dayKey = (date: Date | string, timeZone: string) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(date))
  } catch {
    return new Date(date).toISOString().slice(0, 10)
  }
}

/** Whole days from `date`'s local day to `now`'s local day (positive = in the past). */
function daysAgo(date: Date | string, now: Date, timeZone: string): number {
  const utc = (key: string) => {
    const [y, m, d] = key.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((utc(dayKey(now, timeZone)) - utc(dayKey(date, timeZone))) / 86_400_000)
}

/** "Today", "Yesterday", "Monday", then "14 Dec 2026". */
export function dayLabel(date: Date | string, now: Date, timeZone: string): string {
  const days = daysAgo(date, now, timeZone)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days > 1 && days < 7) return fmt(new Date(date), timeZone, { weekday: 'long' })
  return fmt(new Date(date), timeZone, { day: 'numeric', month: 'short', year: 'numeric' })
}

/** "Today 5:00 pm", "Tomorrow 10:00 am", "Yesterday 9:00 am", "Mon 21 Dec, 9:00 am". */
export function dueText(date: Date | string, now: Date, timeZone: string): string {
  const time = clockTime(date, timeZone)
  const days = daysAgo(date, now, timeZone)
  if (days === 0) return `Today ${time}`
  if (days === -1) return `Tomorrow ${time}`
  if (days === 1) return `Yesterday ${time}`
  return `${fmt(new Date(date), timeZone, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`
}
