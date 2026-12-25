import { NextResponse } from 'next/server'
import { handle } from '@/lib/http'
import { requireCronAuth, runCron } from '@/server/cron'
import { logger } from '@/lib/logger'
import {
  enqueueDueFollowUpReminders,
  processPendingDeliveries,
  type ProcessResult,
} from '@/server/communications/communication.service'
import { processWebhookDeliveries, type WebhookProcessResult } from '@/server/webhooks/deliver'
import { runLeadNurture, type NurtureRunResult } from '@/server/follow-ups/nurture'
import { runVisitMessages, type VisitRunResult } from '@/server/follow-ups/visits'
import { queueDailyDigests } from '@/server/follow-ups/digest'
import { queueWeeklyReports } from '@/server/reports/weekly'
import { runReactivation, type ReactivationRunResult } from '@/server/reactivation'
import { runUnitMatching, type MatchRunResult } from '@/server/unit-matches'
import { runMetaConversions, type MetaSendResult } from '@/server/meta-conversions'

async function runCommunications(req: Request) {
  requireCronAuth(req)
  const body = await runCron('communications', communications)
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
}

/**
 * One pass: queue what is due, then send. Each step is isolated so one
 * failing provider does not stop the others; failed steps are reported, and
 * make the run count as failed in the health check.
 */
async function communications() {
  const now = new Date()
  const empty: ProcessResult = { claimed: 0, sent: 0, retried: 0, failed: 0 }
  const failedSteps: string[] = []
  const step = async <T>(name: string, run: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      failedSteps.push(name)
      logger.error(`${name} failed`, { error: error instanceof Error ? error.message : String(error) })
      return fallback
    }
  }
  // Queue first, so this pass's sends include what was just queued.
  const remindersQueued = await step('follow-up reminder enqueue', () => enqueueDueFollowUpReminders({ now }), 0)
  const nurture = await step<NurtureRunResult | null>('lead follow-ups', () => runLeadNurture({ now }), null)
  const visits = await step<VisitRunResult | null>('visit messages', () => runVisitMessages({ now }), null)
  const reactivation = await step<ReactivationRunResult | null>('old lead re-contact', () => runReactivation({ now }), null)
  const digests = await step('daily digest', () => queueDailyDigests({ now }), 0)
  const weeklyReports = await step('weekly report', () => queueWeeklyReports({ now }), 0)
  const unitMatches = await step<MatchRunResult | null>('unit matches', () => runUnitMatching(now), null)
  const email = await step('email delivery worker', () => processPendingDeliveries({ channel: 'EMAIL', now }), empty)
  const whatsapp = await step('whatsapp delivery worker', () => processPendingDeliveries({ channel: 'WHATSAPP', now }), empty)
  const webhooks = await step<WebhookProcessResult>('webhook delivery worker', () => processWebhookDeliveries({ now }), empty)
  const meta = await step<MetaSendResult | null>('meta conversions', () => runMetaConversions({ now }), null)

  return { ok: failedSteps.length === 0, failedSteps, remindersQueued, nurture, visits, reactivation, digests, weeklyReports, email, whatsapp, webhooks, meta, unitMatches }
}

// Vercel Cron issues GET; POST is kept for manual/automation callers.
export const GET = handle(runCommunications)
export const POST = handle(runCommunications)
