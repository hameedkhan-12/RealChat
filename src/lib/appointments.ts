/** Appointments page: rows, sections and outcome labels. Client-safe. */
import { dayKey } from '@/lib/chat-time'

export type BookingStatus = 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW'
export type BookingOutcome = 'COMPLETED' | 'NO_SHOW' | 'CANCELLED'

export type AppointmentRow = {
  id: string
  name: string
  email: string | null
  phone: string | null
  startsAt: string
  endsAt: string
  status: BookingStatus
  notes: string | null
  agent: string | null
  /** The buyer's lead page is keyed by customer. */
  customerId: string | null
  lead: { status: string; roomId: string } | null
  /** A video call instead of a site visit; `meetingUrl` null means WhatsApp video. */
  video: boolean
  meetingUrl: string | null
  /** The buyer's own zone when they booked from another one. */
  visitorTimezone: string | null
}

export const BOOKING_STATUS: Record<BookingStatus, { label: string; className: string }> = {
  CONFIRMED: { label: 'Booked', className: 'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/20' },
  COMPLETED: { label: 'Visited', className: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20' },
  NO_SHOW: { label: 'No-show', className: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20' },
  CANCELLED: { label: 'Cancelled', className: 'bg-muted text-muted-foreground ring-border' },
}

/** Which outcomes a visit can take now. Only visits that have started can be visited or missed. */
export function outcomesFor(row: Pick<AppointmentRow, 'status' | 'startsAt'>, now: Date): BookingOutcome[] {
  const started = new Date(row.startsAt).getTime() <= now.getTime()
  if (row.status === 'CONFIRMED') return started ? ['COMPLETED', 'NO_SHOW', 'CANCELLED'] : ['CANCELLED']
  // A wrong click can be corrected.
  if (row.status === 'COMPLETED') return ['NO_SHOW']
  if (row.status === 'NO_SHOW') return ['COMPLETED']
  return []
}

export type AppointmentSections = {
  /** Booked visits that have started and still need "Visited" or "No-show". */
  needsOutcome: AppointmentRow[]
  today: AppointmentRow[]
  upcoming: AppointmentRow[]
  /** Visited, no-show and cancelled, newest first. */
  past: AppointmentRow[]
}

export function splitAppointments(rows: AppointmentRow[], now: Date, timeZone: string): AppointmentSections {
  const today = dayKey(now, timeZone)
  const out: AppointmentSections = { needsOutcome: [], today: [], upcoming: [], past: [] }
  for (const r of rows) {
    if (r.status !== 'CONFIRMED') out.past.push(r)
    else if (new Date(r.startsAt).getTime() <= now.getTime()) out.needsOutcome.push(r)
    else if (dayKey(r.startsAt, timeZone) === today) out.today.push(r)
    else out.upcoming.push(r)
  }
  const at = (r: AppointmentRow) => new Date(r.startsAt).getTime()
  out.needsOutcome.sort((a, b) => at(b) - at(a))
  out.today.sort((a, b) => at(a) - at(b))
  out.upcoming.sort((a, b) => at(a) - at(b))
  out.past.sort((a, b) => at(b) - at(a))
  return out
}
