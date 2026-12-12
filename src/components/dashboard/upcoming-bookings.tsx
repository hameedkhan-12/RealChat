import Link from 'next/link'
import { FiCalendar, FiClock } from 'react-icons/fi'
import type { DashboardOverview } from '@/actions/dashboard/overview'
import { formatBookingTime } from '@/lib/dashboard'
import { EmptyState, Panel } from './panel'

export function UpcomingBookings({ items }: { items: DashboardOverview['upcomingBookings'] }) {
  return (
    <Panel title="Upcoming appointments" action={{ label: 'View all', href: '/appointments' }}>
      {items.length === 0 ? (
        <EmptyState
          icon={FiCalendar}
          title="Nothing scheduled"
          description="Confirmed bookings from visitors will show up here."
          action={{ label: 'Set your availability', href: '/availability' }}
        />
      ) : (
        <ul className="space-y-3">
          {items.map((booking) => (
            <li key={booking.id}>
              <Link
                href="/appointments"
                className="flex items-center gap-3 rounded-xl border p-3 transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  <FiClock className="h-4 w-4" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{booking.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {formatBookingTime(booking.startsAt, booking.timezone)} · {booking.domainName}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
