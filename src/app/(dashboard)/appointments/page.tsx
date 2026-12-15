import { CalendarX2 } from 'lucide-react'
import { onGetAllBookingsForCurrentUser } from '@/actions/appointment'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { pickWebsite } from '@/lib/current-website'
import { cn } from '@/lib/utils'

type Booking = { id: string; name: string; email: string; phone: string; date: string | Date; status: string; domainId: string }

const STATUS: Record<string, { label: string; className: string }> = {
  CONFIRMED: { label: 'Confirmed', className: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20' },
  COMPLETED: { label: 'Visited', className: 'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/20' },
  NO_SHOW: { label: 'No-show', className: 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20' },
  CANCELLED: { label: 'Cancelled', className: 'bg-muted text-muted-foreground ring-border' },
}

function BookingTable({ title, bookings, timeZone, empty }: { title: string; bookings: Booking[]; timeZone: string; empty: string }) {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true })
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        {title}
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{bookings.length}</span>
      </h2>
      {bookings.length === 0 ? (
        <div className="flex items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground">
          <CalendarX2 className="size-5 shrink-0" aria-hidden /> {empty}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card shadow-xs">
          <table className="w-full min-w-[640px] table-fixed text-left text-sm">
            <thead className="border-b bg-muted/40 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="w-[22%] px-4 py-3 font-medium">Visitor</th>
                <th className="w-[30%] px-4 py-3 font-medium">Contact</th>
                <th className="w-[20%] px-4 py-3 font-medium">Date</th>
                <th className="w-[13%] px-4 py-3 font-medium">Time</th>
                <th className="px-4 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {bookings.map((b) => {
                const at = new Date(b.date)
                const status = STATUS[b.status] ?? { label: b.status, className: 'bg-muted text-muted-foreground ring-border' }
                return (
                  <tr key={b.id} className="transition-colors hover:bg-muted/40">
                    <td className="px-4 py-3 font-medium">{b.name || 'Unnamed visitor'}</td>
                    <td className="truncate px-4 py-3 text-muted-foreground">
                      <div>{b.email || '-'}</div>
                      {b.phone && <div className="text-xs">{b.phone}</div>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">{day.format(at)}</td>
                    <td className="whitespace-nowrap px-4 py-3 tabular-nums">{time.format(at)}</td>
                    <td className="px-4 py-3">
                      <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', status.className)}>{status.label}</span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

/** Confirmed visits still ahead, and everything else (newest first). */
function splitByTime(all: Booking[]) {
  const now = Date.now()
  const upcoming = all.filter((b) => new Date(b.date).getTime() >= now && b.status === 'CONFIRMED')
  const past = all.filter((b) => !upcoming.includes(b)).reverse()
  return { upcoming, past }
}

export default async function AppointmentsPage({ searchParams }: { searchParams: Promise<{ domain?: string }> }) {
  const sp = await searchParams
  const [account, result] = await Promise.all([onGetAllAccountDomains(), onGetAllBookingsForCurrentUser()])
  const website = await pickWebsite(account?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  const all: Booking[] = result?.ok ? (((result.data as any)?.bookings ?? []) as Booking[]).filter((b) => b.domainId === website.id) : []
  const { upcoming, past } = splitByTime(all)
  const timeZone = (website as { timezone?: string | null }).timezone || 'UTC'

  return (
    <PageContainer>
      <p className="text-sm text-muted-foreground">Times are shown in the website&apos;s time zone ({timeZone}).</p>
      <BookingTable title="Upcoming" bookings={upcoming} timeZone={timeZone} empty="No visits booked yet. Visitors book from the chat widget." />
      <BookingTable title="Past and cancelled" bookings={past} timeZone={timeZone} empty="Nothing here yet." />
    </PageContainer>
  )
}
