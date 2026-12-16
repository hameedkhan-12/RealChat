import 'server-only'
import { getEnv } from '@/env'
import { escapeHtml, sendMail } from '@/lib/mail'
import { getRedis } from '@/lib/rate-limit'
import { alertRecipients } from '@/server/system-status'

/** The same error emails at most once per this window. */
const SAME_ERROR_SECONDS = 30 * 60
/** No more than this many alert emails per hour across all errors. */
const MAX_PER_HOUR = 12

const local = new Map<string, number>()
let localHour = { hour: -1, count: 0 }

/** Collapses ids, numbers and quoted values so one bug is one alert. */
export function fingerprint(message: string): string {
  return message
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, '<id>')
    .replace(/\d+/g, '<n>')
    .replace(/(["'`]).*?\1/g, '<v>')
    .slice(0, 160)
}

/** True when this alert may be sent now (shared via Upstash, else per instance). */
async function allow(key: string, now: number): Promise<boolean> {
  const hour = Math.floor(now / 3_600_000)
  const redis = getRedis()
  if (redis) {
    const first = await redis.set(`alert:fp:${key}`, 1, { nx: true, ex: SAME_ERROR_SECONDS })
    if (first !== 'OK') return false
    const count = await redis.incr(`alert:hour:${hour}`)
    if (count === 1) await redis.expire(`alert:hour:${hour}`, 3_700)
    return count <= MAX_PER_HOUR
  }
  const until = local.get(key)
  if (until && until > now) return false
  local.set(key, now + SAME_ERROR_SECONDS * 1000)
  if (local.size > 500) local.clear()
  if (localHour.hour !== hour) localHour = { hour, count: 0 }
  localHour.count += 1
  return localHour.count <= MAX_PER_HOUR
}

/**
 * Emails the operators about an error logged in production, throttled so one
 * failing provider cannot flood an inbox. Meta is already redacted by the
 * logger. Never throws and never logs through the logger (no loops).
 */
export async function alertError(message: string, meta?: Record<string, unknown>): Promise<void> {
  try {
    const env = getEnv()
    if (env.NODE_ENV !== 'production' || !env.SMTP_HOST) return
    const to = alertRecipients(env)
    if (!to.length) return
    if (!(await allow(fingerprint(message), Date.now()))) return
    const details = JSON.stringify(meta ?? {}, null, 2)
    const when = new Date().toISOString()
    await sendMail({
      to,
      subject: `[RealChat] Error: ${message}`,
      text: `${message}\n\nTime (UTC): ${when}\n\n${details}\n\nSystem status: ${env.NEXT_PUBLIC_APP_URL}/admin\nSimilar errors are not emailed again for 30 minutes.`,
      html: `<p><strong>${escapeHtml(message)}</strong></p><p>Time (UTC): ${when}</p><pre>${escapeHtml(details)}</pre><p><a href="${env.NEXT_PUBLIC_APP_URL}/admin">Open system status</a>. Similar errors are not emailed again for 30 minutes.</p>`,
    })
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', msg: 'error alert email failed', meta: { error: String(error) } }))
  }
}
