import { getUserConversationStats } from '@/actions/dashboard'
import { getDashboardOverview } from '@/actions/dashboard/overview'
import { onGetAllAccountDomains } from '@/actions/settings'
import { ActivityChart } from '@/components/dashboard/activity-chart'
import { AttentionBanner, type AttentionItem } from '@/components/dashboard/attention-banner'
import { ConversationBreakdown } from '@/components/dashboard/conversation-breakdown'
import { Greeting } from '@/components/dashboard/greeting'
import { LeadsSnapshot } from '@/components/dashboard/leads-snapshot'
import { QuickActions } from '@/components/dashboard/quick-actions'
import { RecentConversations } from '@/components/dashboard/recent-conversations'
import { StatCard } from '@/components/dashboard/stat-card'
import { TodayPanel } from '@/components/dashboard/today-panel'
import { TrendTile } from '@/components/dashboard/trend-tile'
import { weekTrend } from '@/lib/dashboard-trends'
import { UpcomingBookings } from '@/components/dashboard/upcoming-bookings'
import { PageContainer } from '@/components/shell/page'
import { SetupChecklist } from '@/components/dashboard/setup-checklist'
import { pickWebsite } from '@/lib/current-website'
import { requireUser } from '@/lib/auth'
import { client } from '@/lib/prisma'
import { getSetupSteps, type SetupStep } from '@/server/onboarding'
import { buttonVariants } from '@/components/ui/button'
import type { ConversationStats } from '@/lib/dashboard'
import { cn } from '@/lib/utils'
import { currentUser } from '@clerk/nextjs/server'
import Link from 'next/link'
import React from 'react'
import {
  FiActivity,
  FiAlertCircle,
  FiAward,
  FiCalendar,
  FiClock,
  FiCode,
  FiHeadphones,
  FiMessageSquare,
  FiUserCheck,
  FiUsers,
} from 'react-icons/fi'

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** Setup steps for the current website, for its owners only. */
async function ownerSetup(domains: { id: string; name: string }[]) {
  const website = await pickWebsite(domains)
  if (!website) return null
  const { user } = await requireUser()
  const member = await client.domainMember.findUnique({
    where: { domainId_userId: { domainId: website.id, userId: user.id } },
    select: { role: true },
  })
  if (member?.role !== 'OWNER') return null
  const steps: SetupStep[] = await getSetupSteps(website.id)
  return { steps, websiteName: website.name }
}

const Page = async ({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) => {
  const [user, statsRes, overviewRes, account] = await Promise.all([
    currentUser(),
    getUserConversationStats(),
    getDashboardOverview(),
    onGetAllAccountDomains(),
  ])
  const websiteCount = account?.domains?.length ?? 0
  const [setup, sp] = await Promise.all([ownerSetup(account?.domains ?? []).catch(() => null), searchParams])

  const stats: ConversationStats | null = statsRes?.ok ? (statsRes.data as ConversationStats) : null
  const overview = overviewRes.ok ? overviewRes.data : null
  const loadFailed = !statsRes?.ok || !overviewRes.ok

  const waiting = stats?.waitingAgent ?? 0
  const overdue = overview?.overdueFollowUps ?? 0
  const trends = overview?.trends ?? null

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
    <PageContainer>
          {/* Hero */}
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <Greeting name={user?.firstName} />
              {websiteCount > 1 && <p className="mt-1 text-sm text-muted-foreground">Figures cover all your websites.</p>}
            </div>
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

          {setup && <SetupChecklist steps={setup.steps} websiteName={setup.websiteName} welcome={sp.welcome === '1'} />}

          <AttentionBanner items={attention} />

          {/* Right now: states someone should act on */}
          <section aria-labelledby="kpi-now" className="space-y-3">
            <h2 id="kpi-now" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Right now</h2>
            <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
              <StatCard title="Waiting for an agent" value={waiting} icon={FiHeadphones} tone="amber" href="/conversations?status=WAITING_AGENT" highlight={waiting > 0} />
              <StatCard title="Live with an agent" value={stats?.live ?? 0} icon={FiActivity} tone="green" href="/conversations?status=LIVE" />
              <StatCard title="Assigned to me" value={stats?.assignedToMe ?? 0} icon={FiUserCheck} tone="blue" href="/conversations" />
              <StatCard title="Overdue follow-ups" value={overdue} icon={FiClock} tone={overdue > 0 ? 'rose' : 'neutral'} href="/follow-ups" />
            </div>
          </section>

          {/* This week against the week before */}
          {trends && (
            <section aria-labelledby="kpi-week" className="space-y-3">
              <h2 id="kpi-week" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Last 7 days</h2>
              <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
                <TrendTile title="Conversations" trend={weekTrend(trends.series.conversations)} icon={FiMessageSquare} tone="neutral" href="/conversations" />
                <TrendTile title="New leads" trend={weekTrend(trends.series.leads)} icon={FiUsers} tone="violet" href="/pipeline" />
                <TrendTile title="Visits booked" trend={weekTrend(trends.series.visits)} icon={FiCalendar} tone="blue" href="/appointments" />
                <TrendTile title="Sales won" trend={weekTrend(trends.series.won)} icon={FiAward} tone="green" href="/pipeline" />
              </div>
            </section>
          )}

          {/* Detail panels */}
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-6 lg:col-span-2">
              {trends && <ActivityChart trends={trends} />}
              <RecentConversations items={overview?.recentConversations ?? []} />
              <ConversationBreakdown stats={stats} />
            </div>
            <div className="space-y-6">
              {overview && <TodayPanel today={overview.today} />}
              <QuickActions />
              <UpcomingBookings items={overview?.upcomingBookings ?? []} />
              <LeadsSnapshot byStatus={overview?.leadsByStatus ?? {}} />
            </div>
          </div>
    </PageContainer>
  )
}

export default Page
