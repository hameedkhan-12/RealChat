'use client'

import Link from 'next/link'
import { useMemo, useState } from 'react'
import { CalendarX2, Check, MessageSquare, Phone, UserX, Video, X } from 'lucide-react'
import { toast } from 'sonner'
import { onSetAppointmentOutcome } from '@/actions/appointment'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { BOOKING_STATUS, outcomesFor, splitAppointments, type AppointmentRow, type BookingOutcome } from '@/lib/appointments'
import { clockTime, dayKey, dayLabel } from '@/lib/chat-time'
import { cn } from '@/lib/utils'
import { clock, clocksDiffer, zoneLabel } from '@/lib/overseas'

type Props = { domainId: string; initialRows: AppointmentRow[]; timeZone: string; nowIso: string }

const OUTCOME_BUTTON: Record<BookingOutcome, { label: string; icon: typeof Check; className: string }> = {
  COMPLETED: { label: 'Visited', icon: Check, className: 'border-emerald-600/30 text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-500/10' },
  NO_SHOW: { label: 'No-show', icon: UserX, className: 'border-amber-600/30 text-amber-800 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-500/10' },
  CANCELLED: { label: 'Cancel', icon: X, className: 'text-muted-foreground hover:bg-muted' },
}

/** "Tomorrow" for the next day; otherwise the inbox's day label. */
function visitDay(iso: string, now: Date, timeZone: string) {
  if (dayKey(iso, timeZone) === dayKey(new Date(now.getTime() + 86_400_000), timeZone)) return 'Tomorrow'
  return dayLabel(iso, now, timeZone)
}

const ERRORS: Record<string, string> = {
  VISIT_NOT_STARTED: 'This visit has not started yet.',
  BOOKING_CHANGED: 'Someone else just changed this visit. Reload the page.',
  BOOKING_NOT_FOUND: 'This visit was deleted. Reload the page.',
}

export function AppointmentsClient({ domainId, initialRows, timeZone, nowIso }: Props) {
  const [rows, setRows] = useState(initialRows)
  const [cancelling, setCancelling] = useState<AppointmentRow | null>(null)
  // The server's clock, so the first render matches; the page is reloaded often enough.
  const now = useMemo(() => new Date(nowIso), [nowIso])
  const sections = useMemo(() => splitAppointments(rows, now, timeZone), [rows, now, timeZone])

  const setOutcome = (row: AppointmentRow, outcome: BookingOutcome) => {
    setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, status: outcome } : r)))
    void onSetAppointmentOutcome(domainId, row.id, outcome).then((res) => {
      if (!res.ok) {
        setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, status: row.status } : r)))
        toast.error(ERRORS[res.error] ?? 'Could not save. Try again.')
        return
      }
      if (res.data.leadMoved) {
        setRows((prev) => prev.map((r) => (r.customerId === row.customerId && r.lead ? { ...r, lead: { ...r.lead, status: 'SITE_VISIT_COMPLETED' } } : r)))
      }
      toast.success(
        outcome === 'COMPLETED'
          ? res.data.leadMoved
            ? `${row.name} marked visited. Their lead moved to Visited.`
            : `${row.name} marked visited.`
          : outcome === 'NO_SHOW'
            ? `${row.name} marked as a no-show. The follow-up message offers a new time.`
            : 'Visit cancelled.',
      )
    })
  }

  const total = rows.length
  return (
    <div className="space-y-8">
      <p className="text-sm text-muted-foreground">
        Times are in {timeZone}. Mark each visit after it happens, so the pipeline and the sales report stay right.
      </p>

      {total === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-card px-6 py-12 text-center">
          <CalendarX2 className="size-6 text-muted-foreground" />
          <p className="font-medium">No visits yet</p>
          <p className="max-w-sm text-sm text-muted-foreground">Visitors book site visits from the chat widget or a payment plan link. They will show here.</p>
        </div>
      ) : (
        <>
          {sections.needsOutcome.length > 0 && (
            <Section title="Needs an outcome" hint="These visits have started. Did the buyer come?" rows={sections.needsOutcome} tone="attention" {...{ timeZone, now, setOutcome, setCancelling }} />
          )}
          <Section title="Today" rows={sections.today} empty="No more visits today." {...{ timeZone, now, setOutcome, setCancelling }} />
          <Section title="Coming up" rows={sections.upcoming} empty="Nothing booked after today." {...{ timeZone, now, setOutcome, setCancelling }} />
          {sections.past.length > 0 && <Section title="Past" rows={sections.past} {...{ timeZone, now, setOutcome, setCancelling }} />}
        </>
      )}

      <AlertDialog open={!!cancelling} onOpenChange={(open) => !open && setCancelling(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this visit?</AlertDialogTitle>
            <AlertDialogDescription>
              {cancelling?.name}&apos;s visit will be cancelled and no reminders or after-visit message will be sent. Let the buyer know yourself.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the visit</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() => {
                if (cancelling) setOutcome(cancelling, 'CANCELLED')
                setCancelling(null)
              }}
            >
              Cancel visit
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function Section({
  title,
  hint,
  rows,
  empty,
  tone,
  timeZone,
  now,
  setOutcome,
  setCancelling,
}: {
  title: string
  hint?: string
  rows: AppointmentRow[]
  empty?: string
  tone?: 'attention'
  timeZone: string
  now: Date
  setOutcome: (row: AppointmentRow, outcome: BookingOutcome) => void
  setCancelling: (row: AppointmentRow) => void
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          {title}
          <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', tone === 'attention' ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' : 'bg-muted text-muted-foreground')}>
            {rows.length}
          </span>
        </h2>
        {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
      </div>
      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed bg-card px-4 py-4 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className={cn('divide-y rounded-xl border bg-card shadow-xs', tone === 'attention' && 'border-amber-300/70 dark:border-amber-500/30')}>
          {rows.map((r) => {
            const status = BOOKING_STATUS[r.status]
            const outcomes = outcomesFor(r, now)
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="w-28 shrink-0">
                  <p className="text-sm font-medium tabular-nums">{clockTime(r.startsAt, timeZone)}</p>
                  <p className="text-xs text-muted-foreground">{visitDay(r.startsAt, now, timeZone)}</p>
                  {r.visitorTimezone && clocksDiffer(new Date(r.startsAt), timeZone, r.visitorTimezone) && (
                    <p className="text-xs text-muted-foreground" title="The buyer's own clock">
                      {clock(new Date(r.startsAt), r.visitorTimezone)} {zoneLabel(r.visitorTimezone)}
                    </p>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {r.customerId && r.lead ? (
                      <Link href={`/leads/${r.customerId}`} className="truncate text-sm font-medium hover:underline">
                        {r.name}
                      </Link>
                    ) : (
                      <span className="truncate text-sm font-medium">{r.name}</span>
                    )}
                    <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', status.className)}>{status.label}</span>
                    {r.video && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 ring-1 ring-inset ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/20">
                        <Video className="size-3" /> {r.meetingUrl ? 'Video call' : 'WhatsApp video'}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {[r.phone, r.email, r.agent && `with ${r.agent}`].filter(Boolean).join(' · ') || 'No contact details'}
                    {r.notes && <span className="italic"> · {r.notes}</span>}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {r.video && r.meetingUrl && r.status === 'CONFIRMED' && (
                    <a href={r.meetingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1 rounded-lg border bg-card px-2.5 text-xs font-medium text-violet-700 hover:bg-violet-50 dark:text-violet-300 dark:hover:bg-violet-500/10">
                      <Video className="size-3.5" /> Join
                    </a>
                  )}
                  {r.phone && (
                    <a href={`tel:${r.phone}`} className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Call ${r.name}`}>
                      <Phone className="size-4" />
                    </a>
                  )}
                  {r.lead && (
                    <Link href={`/conversations/${r.lead.roomId}`} className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Open chat with ${r.name}`}>
                      <MessageSquare className="size-4" />
                    </Link>
                  )}
                  {outcomes.map((o) => {
                    const b = OUTCOME_BUTTON[o]
                    const label = r.status === 'CONFIRMED' ? b.label : o === 'COMPLETED' ? 'Change to visited' : 'Change to no-show'
                    return (
                      <button
                        key={o}
                        type="button"
                        onClick={() => (o === 'CANCELLED' ? setCancelling(r) : setOutcome(r, o))}
                        className={cn('inline-flex h-8 items-center gap-1 rounded-lg border bg-card px-2.5 text-xs font-medium transition-colors', r.status === 'CONFIRMED' ? b.className : 'text-muted-foreground hover:bg-muted')}
                      >
                        {r.status === 'CONFIRMED' && <b.icon className="size-3.5" />}
                        {label}
                      </button>
                    )
                  })}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
