import { getUserAppointments } from '@/actions/appointment'
import { getUserClients, getUserConversationStats } from '@/actions/dashboard'
import { getDashboardOverview } from '@/actions/dashboard/overview'
import { AttentionBanner, type AttentionItem } from '@/components/dashboard/attention-banner'
import { ConversationBreakdown } from '@/components/dashboard/conversation-breakdown'
import { Greeting } from '@/components/dashboard/greeting'
import { LeadsSnapshot } from '@/components/dashboard/leads-snapshot'
import { QuickActions } from '@/components/dashboard/quick-actions'
import { RecentConversations } from '@/components/dashboard/recent-conversations'
import { StatCard } from '@/components/dashboard/stat-card'
import { UpcomingBookings } from '@/components/dashboard/upcoming-bookings'
import InfoBar from '@/components/infobar'
import { buttonVariants } from '@/components/ui/button'
import type { ConversationStats } from '@/lib/dashboard'
import { cn } from '@/lib/utils'
import { currentUser } from '@clerk/nextjs/server'
import Link from 'next/link'
import React from 'react'
import {
  FiActivity,
  FiAlertCircle,
  FiCalendar,
  FiCheckCircle,
  FiClock,
  FiCode,
  FiHeadphones,
  FiMessageSquare,
  FiUserCheck,
  FiUsers,
} from 'react-icons/fi'

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

const Page = async () => {
  const [user, clientsRes, bookingsRes, statsRes, overviewRes] = await Promise.all([
    currentUser(),
    getUserClients(),
    getUserAppointments(),
    getUserConversationStats(),
    getDashboardOverview(),
  ])

  const clients = clientsRes?.ok ? (clientsRes.data as number) : 0
  const bookings = bookingsRes?.ok ? (bookingsRes.data as number) : 0
  const stats: ConversationStats | null = statsRes?.ok ? (statsRes.data as ConversationStats) : null
  const overview = overviewRes.ok ? overviewRes.data : null
  const loadFailed = !statsRes?.ok || !overviewRes.ok

  const waiting = stats?.waitingAgent ?? 0
  const overdue = overview?.overdueFollowUps ?? 0

  const attention: AttentionItem[] = []
  if (waiting > 0) {
    attention.push({
      key: 'waiting',
      icon: FiHeadphones,
      title: `${plural(waiting, 'visitor is', 'visitors are')} waiting for an agent`,
      description: 'They asked for a human. Reply while the conversation is still warm.',
      href: '/conversations',
    })
  }
  if (overdue > 0) {
    attention.push({
      key: 'overdue',
      icon: FiAlertCircle,
      title: `${plural(overdue, 'follow-up is', 'follow-ups are')} overdue`,
      description: 'Assigned to you and past their due time.',
      href: '/follow-ups',
    })
  }

  return (
    <>
      <InfoBar />
      <div className="chat-window h-0 w-full flex-1 overflow-y-auto">
        <div className="w-full space-y-6 pb-10 pr-4">
          {/* Hero */}
          <div className="flex flex-wrap items-end justify-between gap-4">
            <Greeting name={user?.firstName} />
            <div className="flex flex-wrap gap-2">
              <Link href="/conversations" className={cn(buttonVariants(), 'gap-2')}>
                <FiMessageSquare className="h-4 w-4" aria-hidden /> Open inbox
              </Link>
              <Link href="/embed" className={cn(buttonVariants({ variant: 'outline' }), 'gap-2')}>
                <FiCode className="h-4 w-4" aria-hidden /> Embed widget
              </Link>
            </div>
          </div>

          {loadFailed && (
            <p
              role="alert"
              className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
            >
              <FiAlertCircle className="h-4 w-4 shrink-0" aria-hidden />
              Some figures couldn&apos;t be loaded. Refresh the page to try again.
            </p>
          )}

          <AttentionBanner items={attention} />

          {/* Headline numbers */}
          <section aria-label="Key figures" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard title="Total conversations" value={stats?.total ?? 0} icon={FiMessageSquare} tone="blue" href="/conversations" />
            <StatCard title="Live with an agent" value={stats?.live ?? 0} icon={FiActivity} tone="green" href="/conversations" />
            <StatCard
              title="Waiting for an agent"
              value={waiting}
              icon={FiHeadphones}
              tone="amber"
              href="/conversations"
              highlight={waiting > 0}
            />
            <StatCard title="Potential clients" value={clients} icon={FiUsers} tone="violet" href="/leads" />
            <StatCard title="Appointments" value={bookings} icon={FiCalendar} tone="violet" href="/appointments" />
            <StatCard title="Closed conversations" value={stats?.closed ?? 0} icon={FiCheckCircle} tone="neutral" href="/conversations" />
            <StatCard title="Assigned to me" value={stats?.assignedToMe ?? 0} icon={FiUserCheck} tone="blue" href="/conversations" />
            <StatCard
              title="Overdue follow-ups"
              value={overdue}
              icon={FiClock}
              tone={overdue > 0 ? 'rose' : 'neutral'}
              href="/follow-ups"
            />
          </section>

          {/* Detail panels */}
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-6 lg:col-span-2">
              <ConversationBreakdown stats={stats} />
              <RecentConversations items={overview?.recentConversations ?? []} />
            </div>
            <div className="space-y-6">
              <QuickActions />
              <UpcomingBookings items={overview?.upcomingBookings ?? []} />
              <LeadsSnapshot byStatus={overview?.leadsByStatus ?? {}} />
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

export default Page
