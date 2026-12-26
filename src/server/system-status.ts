import 'server-only'
import { client } from '@/lib/prisma'
import { getEnv } from '@/env'
import { getAgentProvider } from '@/server/agent/run'
import { getCronStatus, type CronStatus } from '@/server/cron'

export type CheckLevel = 'ok' | 'warn' | 'fail'
export type Check = { key: string; label: string; level: CheckLevel; detail: string }
export type SystemStatus = {
  status: 'ok' | 'degraded' | 'down'
  checkedAt: Date
  checks: Check[]
  crons: CronStatus[]
}

const MINUTE = 60_000

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now()
  const value = await run()
  return { value, ms: Math.round(performance.now() - start) }
}

/**
 * What an operator needs to know before and after go-live, from cheap
 * indexed queries: can we reach the database, did migrations apply, are the
 * schedules firing, is anything stuck, and which integrations are configured.
 * Never includes secret values.
 */
export async function getSystemStatus(now: Date = new Date()): Promise<SystemStatus> {
  const checks: Check[] = []

  let db: { ms: number } | null = null
  try {
    db = await timed(() => client.$queryRaw`SELECT 1`)
    checks.push({
      key: 'database',
      label: 'Database',
      level: db.ms > 250 ? 'warn' : 'ok',
      detail: `Reachable in ${db.ms} ms${db.ms > 250 ? ' (slow: the database may be waking up, or the app runs in another region; see docs/GO_LIVE.md)' : ''}`,
    })
  } catch (error) {
    checks.push({ key: 'database', label: 'Database', level: 'fail', detail: error instanceof Error ? error.message.split('\n').pop()!.slice(0, 200) : 'Unreachable' })
    return { status: 'down', checkedAt: now, checks, crons: [] }
  }

  const [migrations, crons, stuckEmail, stuckWhatsapp, failedDeliveries, failedInbound] = await Promise.all([
    client.$queryRaw<{ name: string; failed: boolean }[]>`
      SELECT migration_name AS name, (finished_at IS NULL OR rolled_back_at IS NOT NULL) AS failed
      FROM "_prisma_migrations" ORDER BY started_at DESC LIMIT 1`.catch(() => null),
    getCronStatus(now).catch(() => [] as CronStatus[]),
    client.communicationDelivery.count({ where: { channel: 'EMAIL', status: 'PENDING', createdAt: { lt: new Date(now.getTime() - 15 * MINUTE) } } }),
    client.communicationDelivery.count({ where: { channel: 'WHATSAPP', status: 'PENDING', createdAt: { lt: new Date(now.getTime() - 15 * MINUTE) } } }),
    client.communicationDelivery.count({ where: { status: 'FAILED', updatedAt: { gte: new Date(now.getTime() - 24 * 60 * MINUTE) } } }),
    client.inboundEvent.count({ where: { status: 'FAILED', receivedAt: { gte: new Date(now.getTime() - 24 * 60 * MINUTE) } } }),
  ])

  const latest = migrations?.[0]
  checks.push(
    !latest
      ? { key: 'migrations', label: 'Migrations', level: 'fail', detail: 'No migration history. Run npm run db:deploy.' }
      : latest.failed
        ? { key: 'migrations', label: 'Migrations', level: 'fail', detail: `${latest.name} did not finish. Fix it, then run npm run db:deploy.` }
        : { key: 'migrations', label: 'Migrations', level: 'ok', detail: `Latest: ${latest.name}` }
  )

  for (const cron of crons) {
    const ago = cron.lastStartedAt ? Math.round((now.getTime() - cron.lastStartedAt.getTime()) / MINUTE) : null
    checks.push({
      key: `cron:${cron.name}`,
      label: `Schedule: ${cron.name}`,
      level: cron.stale ? 'fail' : cron.lastOk === false ? 'warn' : 'ok',
      detail: cron.stale
        ? ago === null
          ? `Never ran. Call ${cron.path} on a schedule (see docs/GO_LIVE.md).`
          : `Last ran ${ago} min ago. The schedule seems to have stopped.`
        : cron.lastOk === false
          ? `Ran ${ago} min ago with errors: ${cron.lastError ?? 'unknown'}`
          : `Ran ${ago} min ago`,
    })
  }

  const stuck = stuckEmail + stuckWhatsapp
  checks.push({
    key: 'outbox',
    label: 'Notifications',
    level: stuck > 0 ? 'warn' : 'ok',
    detail:
      stuck > 0
        ? `${stuck} waiting over 15 min (${stuckEmail} email, ${stuckWhatsapp} WhatsApp). Is the communications schedule running?`
        : `Nothing stuck. ${failedDeliveries} failed in the last 24 h.`,
  })
  if (failedInbound > 0) {
    checks.push({ key: 'inbound', label: 'WhatsApp inbound', level: 'warn', detail: `${failedInbound} events failed in the last 24 h (see docs/BACKGROUND_JOBS.md to replay).` })
  }

  const env = getEnv()
  const configured = (key: string, label: string, on: boolean, hint: string, level: CheckLevel = 'warn') =>
    checks.push({ key, label, level: on ? 'ok' : level, detail: on ? 'Configured' : hint })
  configured('ai', 'AI sales agent', Boolean(getAgentProvider()), 'ANTHROPIC_API_KEY is not set; the agent stays off.')
  configured('email', 'Email (SMTP)', Boolean(env.SMTP_HOST && env.SMTP_FROM), 'SMTP is not set; no lead or handoff emails.')
  configured('voice', 'Voice notes', Boolean(env.SONIOX_API_KEY || env.TRANSCRIBE_API_KEY), 'No SONIOX_API_KEY; WhatsApp voice notes stay audio only (optional).', 'ok')
  configured('whatsapp', 'WhatsApp webhook', Boolean(env.WHATSAPP_APP_SECRET && env.WHATSAPP_VERIFY_TOKEN), 'Not set; WhatsApp is off (optional).', 'ok')
  configured('alerts', 'Error alerts', alertRecipients(env).length > 0, 'No ALERT_EMAILS or PLATFORM_ADMIN_EMAILS; nobody is told about errors.')
  configured('appUrl', 'Public URL', env.NODE_ENV !== 'production' || env.NEXT_PUBLIC_APP_URL.startsWith('https://'), 'NEXT_PUBLIC_APP_URL must be https in production.', 'fail')

  return {
    // Only an unreachable database is "down"; everything else still serves chats.
    status: checks.every((c) => c.level === 'ok') ? 'ok' : 'degraded',
    checkedAt: now,
    checks,
    crons,
  }
}

/** ALERT_EMAILS ("off" disables), else the platform admins. */
export function alertRecipients(env: { ALERT_EMAILS?: string; PLATFORM_ADMIN_EMAILS: string[] }): string[] {
  const raw = env.ALERT_EMAILS?.trim()
  if (raw?.toLowerCase() === 'off') return []
  if (raw) return raw.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
  return env.PLATFORM_ADMIN_EMAILS
}
