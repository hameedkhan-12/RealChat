/**
 * Buyers abroad: which country a phone number is from, and visit times shown
 * on the buyer's own clock. Client-safe (no server imports).
 */

export type BuyerCountry = {
  name: string
  /** A single time zone for the whole country, or null where it has several. */
  timeZone: string | null
}

/**
 * Calling codes where most overseas Pakistanis live. Only these count as
 * "abroad": an unknown prefix is more often a mistyped local number than a
 * buyer from another country.
 */
const COUNTRIES: Record<string, BuyerCountry> = {
  '971': { name: 'UAE', timeZone: 'Asia/Dubai' },
  '966': { name: 'Saudi Arabia', timeZone: 'Asia/Riyadh' },
  '974': { name: 'Qatar', timeZone: 'Asia/Qatar' },
  '968': { name: 'Oman', timeZone: 'Asia/Muscat' },
  '965': { name: 'Kuwait', timeZone: 'Asia/Kuwait' },
  '973': { name: 'Bahrain', timeZone: 'Asia/Bahrain' },
  '44': { name: 'UK', timeZone: 'Europe/London' },
  '353': { name: 'Ireland', timeZone: 'Europe/Dublin' },
  '1': { name: 'USA or Canada', timeZone: null },
  '61': { name: 'Australia', timeZone: null },
  '64': { name: 'New Zealand', timeZone: 'Pacific/Auckland' },
  '49': { name: 'Germany', timeZone: 'Europe/Berlin' },
  '39': { name: 'Italy', timeZone: 'Europe/Rome' },
  '34': { name: 'Spain', timeZone: 'Europe/Madrid' },
  '33': { name: 'France', timeZone: 'Europe/Paris' },
  '31': { name: 'Netherlands', timeZone: 'Europe/Amsterdam' },
  '32': { name: 'Belgium', timeZone: 'Europe/Brussels' },
  '30': { name: 'Greece', timeZone: 'Europe/Athens' },
  '45': { name: 'Denmark', timeZone: 'Europe/Copenhagen' },
  '46': { name: 'Sweden', timeZone: 'Europe/Stockholm' },
  '47': { name: 'Norway', timeZone: 'Europe/Oslo' },
  '90': { name: 'Turkey', timeZone: 'Europe/Istanbul' },
  '60': { name: 'Malaysia', timeZone: 'Asia/Kuala_Lumpur' },
  '65': { name: 'Singapore', timeZone: 'Asia/Singapore' },
  '852': { name: 'Hong Kong', timeZone: 'Asia/Hong_Kong' },
  '86': { name: 'China', timeZone: 'Asia/Shanghai' },
  '81': { name: 'Japan', timeZone: 'Asia/Tokyo' },
  '82': { name: 'South Korea', timeZone: 'Asia/Seoul' },
  '27': { name: 'South Africa', timeZone: 'Africa/Johannesburg' },
}

/** Calling codes that count as abroad, for a database "starts with" filter. */
export const OVERSEAS_PREFIXES = Object.keys(COUNTRIES)

/** The buyer's country from a Customer.phoneKey, or null for Pakistan or unknown. */
export function buyerCountry(phoneKey: string | null | undefined): BuyerCountry | null {
  if (!phoneKey || phoneKey.startsWith('92')) return null
  for (const len of [3, 2, 1]) {
    const hit = COUNTRIES[phoneKey.slice(0, len)]
    if (hit) return hit
  }
  return null
}

function offsetMinutes(at: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(at)
    const n = (type: string) => Number(parts.find((p) => p.type === type)?.value)
    const local = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'))
    return Math.round((local - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000)
  } catch {
    return null
  }
}

/** True when the two zones show a different clock at that moment. */
export function clocksDiffer(at: Date, a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || a === b) return false
  const x = offsetMinutes(at, a)
  const y = offsetMinutes(at, b)
  return x != null && y != null && x !== y
}

/** "Pakistan time" for Asia/Karachi, else "Dubai time". */
export function zoneLabel(timeZone: string): string {
  if (timeZone === 'Asia/Karachi') return 'Pakistan time'
  const city = timeZone.split('/').pop()?.replace(/_/g, ' ')
  return city ? `${city} time` : timeZone
}

export function clock(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }).format(at)
  } catch {
    return at.toISOString().slice(11, 16)
  }
}

function dayAndClock(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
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

/**
 * A visit time for the buyer: on their own clock first when they are in
 * another zone, with the office's clock after it.
 * "Sat, 3 Jan, 7:00 pm your time (8:00 pm Pakistan time)".
 */
export function visitWhen(at: Date, officeZone: string, buyerZone?: string | null): string {
  if (buyerZone && clocksDiffer(at, officeZone, buyerZone)) {
    return `${dayAndClock(at, buyerZone)} your time (${clock(at, officeZone)} ${zoneLabel(officeZone)})`
  }
  return dayAndClock(at, officeZone)
}

/** The same moment for the team: office clock, then the buyer's. */
export function visitWhenForTeam(at: Date, officeZone: string, buyerZone?: string | null): string {
  const office = dayAndClock(at, officeZone)
  return buyerZone && clocksDiffer(at, officeZone, buyerZone) ? `${office} (${clock(at, buyerZone)} ${zoneLabel(buyerZone)})` : office
}

export type LocalSlot = {
  start: string
  end: string
  startLocal: string
  endLocal: string
  dateLocal: string
  /** The office's clock, when the slot is shown on the visitor's own. */
  officeLocal?: string
}

function ymd(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
  } catch {
    return at.toISOString().slice(0, 10)
  }
}

/**
 * Re-labels open slots on the visitor's clock (and calendar day) when they
 * are in another zone, keeping the office time beside each one. Unchanged
 * when the clocks agree or either zone is unknown.
 */
export function localizeSlots<T extends LocalSlot>(slots: T[], officeZone: string | null | undefined, visitorZone: string | null | undefined): T[] {
  if (!officeZone || !visitorZone || officeZone === visitorZone) return slots
  return slots.map((s) => {
    const start = new Date(s.start)
    if (!clocksDiffer(start, officeZone, visitorZone)) return s
    const end = new Date(s.end)
    return {
      ...s,
      startLocal: clock(start, visitorZone),
      endLocal: clock(end, visitorZone),
      dateLocal: ymd(start, visitorZone),
      officeLocal: `${clock(start, officeZone)} ${zoneLabel(officeZone)}`,
    }
  })
}

/** One start time on the visitor's clock, or null when it reads the same as the office's. */
export function localizeStart(startIso: string, officeZone: string | null | undefined, visitorZone: string | null | undefined) {
  if (!officeZone || !visitorZone) return null
  const start = new Date(startIso)
  if (!clocksDiffer(start, officeZone, visitorZone)) return null
  return { date: ymd(start, visitorZone), time: clock(start, visitorZone), officeLocal: `${clock(start, officeZone)} ${zoneLabel(officeZone)}` }
}

/** The browser's zone, or null where it can't tell. */
export function browserZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}
