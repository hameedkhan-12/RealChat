import { NextResponse } from 'next/server'
import { handle } from '@/lib/http'
import { requireCronAuth, runCron } from '@/server/cron'
import { client } from '@/lib/prisma'
import { getEnv } from '@/env'
import { enqueueDueFollowUpReminders } from '@/server/communications/communication.service'

async function runHousekeeping(req: Request) {
  requireCronAuth(req)
  const body = await runCron('housekeeping', housekeeping)
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
}

async function housekeeping() {
  const now = new Date()
  const results: string[] = []

  // ---- Follow-up reminders ----
  // Enqueue database-backed deliveries atomically; the communications worker
  // claims and sends them with bounded retries. Idempotent by follow-up id.
  const reminders = await enqueueDueFollowUpReminders({ now })
  results.push(`followUpRemindersQueued:${reminders}`)

  // ---- Visit reminders ----
  // Sent by the communications cron (runVisitMessages): office timezone,
  // email and WhatsApp, claimed atomically so they are never sent twice.

  // ---- Housekeeping cleanup ----
  const env = getEnv()
  const retentionCutoff = new Date(now.getTime() - env.RETENTION_DAYS * 24 * 60 * 60 * 1000)

  // Close old bot sessions in one statement (avoids N+1 writes).
  const closed = await client.chatRoom.updateMany({
    where: { status: 'BOT', updatedAt: { lt: retentionCutoff } },
    data: { status: 'CLOSED' },
  })
  results.push(`closedRooms:${closed.count}`)

  return { ok: true, results }
}

// Vercel Cron issues GET requests; keep POST for manual/automation callers.
export const POST = handle(runHousekeeping)
export const GET = handle(runHousekeeping)
