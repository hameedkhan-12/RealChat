/**
 * Background worker: `npm run worker`. Runs Graphile Worker on the main
 * Postgres. Stateless, so run as many replicas as the queue needs; jobs are
 * claimed with SKIP LOCKED.
 */
import { run, type TaskList } from 'graphile-worker'
import { getEnv } from '@/env'
import { logger } from '@/lib/logger'
import { client } from '@/lib/prisma'
import { directDatabaseUrl } from '@/lib/database-url'
import { TASKS } from '@/server/jobs/queue'
import { processInboundEvent } from '@/server/communications/whatsapp/inbound-events'
import { replyOnWhatsAppRooms } from '@/server/agent/whatsapp'

const taskList: TaskList = {
  [TASKS.whatsappInbound]: async (payload) => {
    const { eventId } = payload as { eventId?: unknown }
    if (typeof eventId !== 'string') throw new Error('whatsapp.inbound job without eventId')
    const result = await processInboundEvent(eventId)
    if (result?.agentRoomIds.length) await replyOnWhatsAppRooms(result.agentRoomIds)
  },
}

async function main() {
  const env = getEnv()
  const runner = await run({
    // LISTEN/NOTIFY needs a session, so not the PgBouncer pool.
    connectionString: directDatabaseUrl(env),
    concurrency: env.WORKER_CONCURRENCY,
    taskList,
    // No cron file: schedules are added here in code when needed.
    crontab: '',
  })
  logger.info('worker started', { concurrency: env.WORKER_CONCURRENCY })
  await runner.promise
  await client.$disconnect()
}

main().catch((error) => {
  logger.error('worker crashed', { error: error instanceof Error ? error.message : String(error) })
  process.exit(1)
})
