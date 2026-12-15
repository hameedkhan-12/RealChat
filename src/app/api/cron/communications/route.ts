import { NextResponse } from 'next/server'
import { handle, HttpError } from '@/lib/http'
import { getEnv } from '@/env'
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

async function runCommunications(req: Request) {
  const auth = req.headers.get('authorization') || ''
  const secret = getEnv().CRON_SECRET
  if (!secret) throw new HttpError(500, 'CRON_NOT_CONFIGURED')
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  if (token !== secret) throw new HttpError(401, 'UNAUTHORIZED')

  const now = new Date()
  let reminders = 0
  const empty: ProcessResult = { claimed: 0, sent: 0, retried: 0, failed: 0 }
  let email = empty
  let whatsapp = empty

  try {
    reminders = await enqueueDueFollowUpReminders({ now })
  } catch (error) {
    logger.error('follow-up reminder enqueue failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  // Queue first, so this pass's sends include what was just queued.
  let nurture: NurtureRunResult | null = null
  let visits: VisitRunResult | null = null
  let digests = 0
  const step = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run()
    } catch (error) {
      logger.error(`${name} failed`, { error: error instanceof Error ? error.message : String(error) })
      return null
    }
  }
  nurture = await step('lead follow-ups', () => runLeadNurture({ now }))
  visits = await step('visit messages', () => runVisitMessages({ now }))
  digests = (await step('daily digest', () => queueDailyDigests({ now }))) ?? 0

  try {
    email = await processPendingDeliveries({ channel: 'EMAIL', now })
  } catch (error) {
    logger.error('email delivery worker failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  try {
    whatsapp = await processPendingDeliveries({ channel: 'WHATSAPP', now })
  } catch (error) {
    logger.error('whatsapp delivery worker failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }

  let webhooks: WebhookProcessResult = empty
  try {
    webhooks = await processWebhookDeliveries({ now })
  } catch (error) {
    logger.error('webhook delivery worker failed', {
      error: error instanceof Error ? error.message : String(error),
    })
  }

  return NextResponse.json(
    { ok: true, remindersQueued: reminders, nurture, visits, digests, email, whatsapp, webhooks },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}

// Vercel Cron issues GET; POST is kept for manual/automation callers.
export const GET = handle(runCommunications)
export const POST = handle(runCommunications)
