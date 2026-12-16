import 'server-only'
import { after } from 'next/server'
import { logger } from '@/lib/logger'
import type { CommunicationChannel } from '@/lib/communications'

/** Channels with a flush registered on this instance that has not started yet. */
const scheduled = new Set<CommunicationChannel>()

/**
 * Sends newly queued notifications right after the current response, so a
 * lead alert or handoff email reaches the team in seconds instead of waiting
 * for the next communications cron. The cron still handles retries and
 * anything this misses. Outside a request (cron, worker, scripts, tests)
 * after() is unavailable and this does nothing.
 *
 * Several enqueues in one request, or concurrent requests on one instance,
 * share a single flush; claims use SKIP LOCKED, so a flush running beside the
 * cron never sends twice.
 */
export function flushDeliveriesAfterResponse(channel: CommunicationChannel): void {
  if (scheduled.has(channel)) return
  try {
    after(async () => {
      scheduled.delete(channel)
      try {
        const { processPendingDeliveries } = await import('./communication.service')
        await processPendingDeliveries({ channel, limit: 25 })
      } catch (error) {
        logger.warn('immediate delivery flush failed; the cron will retry', {
          channel,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    })
    scheduled.add(channel)
  } catch {
    // Not inside a request: the communications cron sends it.
  }
}
