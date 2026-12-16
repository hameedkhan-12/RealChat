import 'server-only'
import crypto from 'crypto'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { getEnv } from '@/env'
import { HttpError } from '@/lib/errors'
import { logger } from '@/lib/logger'

/** Scheduled endpoints and how often each is expected to run. */
export const CRON_JOBS = {
  communications: { path: '/api/cron/communications', everyMinutes: 1, staleAfterMinutes: 10 },
  housekeeping: { path: '/api/cron/housekeeping', everyMinutes: 24 * 60, staleAfterMinutes: 26 * 60 },
} as const
export type CronName = keyof typeof CRON_JOBS

/**
 * Accepts `Authorization: Bearer $CRON_SECRET` (what Vercel Cron and most
 * external schedulers send). Compared in constant time.
 */
export function requireCronAuth(req: Request): void {
  const secret = getEnv().CRON_SECRET
  if (!secret) throw new HttpError(500, 'CRON_NOT_CONFIGURED')
  const header = req.headers.get('authorization') || ''
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
  const a = crypto.createHash('sha256').update(token).digest()
  const b = crypto.createHash('sha256').update(secret).digest()
  if (!token || !crypto.timingSafeEqual(a, b)) throw new HttpError(401, 'UNAUTHORIZED')
}

/**
 * Runs one scheduled job and records the outcome in CronRun, so health checks
 * and the admin page can tell when a schedule stopped firing or keeps failing.
 * Recording never hides the job's own result or error.
 */
export async function runCron<T>(name: CronName, job: () => Promise<T>): Promise<T> {
  const started = new Date()
  await record(name, () =>
    client.cronRun.upsert({ where: { name }, create: { name, lastStartedAt: started }, update: { lastStartedAt: started } })
  )
  try {
    const result = await job()
    // A job can finish but report failed steps ({ ok: false, failedSteps }).
    const failed = (result as { failedSteps?: unknown } | null)?.failedSteps
    const ok = !(Array.isArray(failed) && failed.length > 0)
    await finish(name, started, ok, result, ok ? null : `failed steps: ${(failed as string[]).join(', ')}`)
    return result
  } catch (error) {
    await finish(name, started, false, null, error instanceof Error ? error.message : String(error))
    throw error
  }
}

/** Heartbeat writes are best effort: a broken heartbeat must not break the job. */
async function record(name: CronName, write: () => Promise<unknown>) {
  try {
    await write()
  } catch (error) {
    logger.warn('cron heartbeat failed', { name, error: error instanceof Error ? error.message : String(error) })
  }
}

async function finish(name: CronName, started: Date, ok: boolean, result: unknown, error: string | null) {
  const now = new Date()
  await record(name, () =>
    client.cronRun.update({
      where: { name },
      data: {
        lastFinishedAt: now,
        lastOk: ok,
        lastDurationMs: now.getTime() - started.getTime(),
        lastError: error?.slice(0, 500) ?? null,
        lastResult: JSON.parse(JSON.stringify(result ?? null)) as Prisma.InputJsonValue,
        ...(ok ? { okCount: { increment: 1 } } : {}),
      },
    })
  )
}

export type CronStatus = {
  name: CronName
  path: string
  lastStartedAt: Date | null
  lastFinishedAt: Date | null
  lastOk: boolean | null
  lastError: string | null
  /** Never ran, or last start is older than the job's allowance. */
  stale: boolean
}

export async function getCronStatus(now: Date = new Date()): Promise<CronStatus[]> {
  const rows = await client.cronRun.findMany()
  const byName = new Map(rows.map((r) => [r.name, r]))
  return (Object.keys(CRON_JOBS) as CronName[]).map((name) => {
    const job = CRON_JOBS[name]
    const row = byName.get(name)
    const stale = !row || now.getTime() - row.lastStartedAt.getTime() > job.staleAfterMinutes * 60_000
    return {
      name,
      path: job.path,
      lastStartedAt: row?.lastStartedAt ?? null,
      lastFinishedAt: row?.lastFinishedAt ?? null,
      lastOk: row ? row.lastOk : null,
      lastError: row?.lastError ?? null,
      stale,
    }
  })
}
