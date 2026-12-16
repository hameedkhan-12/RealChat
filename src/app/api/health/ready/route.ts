import { NextResponse } from 'next/server'
import { getSystemStatus } from '@/server/system-status'
import { requireCronAuth } from '@/server/cron'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Readiness for uptime monitors: 200 while the database answers, 503 when it
 * does not. Anyone gets the overall status; the per-check details (schedules,
 * stuck notifications, which integrations are set) need
 * `Authorization: Bearer $CRON_SECRET`.
 */
export async function GET(req: Request): Promise<NextResponse> {
  const status = await getSystemStatus()
  let detailed = false
  try {
    requireCronAuth(req)
    detailed = true
  } catch {
    detailed = false
  }
  const body = detailed ? status : { status: status.status, checkedAt: status.checkedAt }
  return NextResponse.json(body, {
    status: status.status === 'down' ? 503 : 200,
    headers: { 'Cache-Control': 'no-store' },
  })
}
