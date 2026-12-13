import 'server-only'
import type { Prisma } from '@prisma/client'

/** Task identifiers. One place, so producers and the worker cannot drift. */
export const TASKS = {
  whatsappInbound: 'whatsapp.inbound',
} as const

export type TaskName = (typeof TASKS)[keyof typeof TASKS]

export type EnqueueOptions = {
  /** Jobs with the same queue name run one at a time, in order. */
  queueName?: string
  /** Replaces a pending job with the same key instead of adding another. */
  jobKey?: string
  maxAttempts?: number
}

/**
 * Adds a Graphile Worker job inside the caller's transaction, so the job
 * exists if and only if the business write commits (no outbox poll needed).
 * Requires the worker schema (`npm run worker:migrate`).
 */
export async function enqueue(
  tx: Prisma.TransactionClient,
  task: TaskName,
  payload: Record<string, unknown>,
  options: EnqueueOptions = {}
): Promise<void> {
  await tx.$executeRaw`SELECT graphile_worker.add_job(
    identifier => ${task}::text,
    payload => ${JSON.stringify(payload)}::json,
    queue_name => ${options.queueName ?? null}::text,
    max_attempts => ${options.maxAttempts ?? null}::int,
    job_key => ${options.jobKey ?? null}::text
  )`
}
