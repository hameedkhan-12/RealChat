import { describe, it, expect, beforeEach, vi } from 'vitest'
import { getEnv } from '@/env'
import {
  enqueueDueFollowUpReminders,
  processPendingDeliveries,
} from '@/server/communications/communication.service'
import { GET, POST } from './route'

vi.mock('@/env', () => ({ getEnv: vi.fn() }))
vi.mock('@/server/cron', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/cron')>()),
  // The heartbeat table is covered by the Postgres tests.
  runCron: (_name: string, job: () => Promise<unknown>) => job(),
}))
vi.mock('@/server/follow-ups/nurture', () => ({ runLeadNurture: vi.fn().mockResolvedValue({ claimed: 0 }) }))
vi.mock('@/server/follow-ups/visits', () => ({ runVisitMessages: vi.fn().mockResolvedValue({ reminders24h: 0 }) }))
vi.mock('@/server/reactivation', () => ({ runReactivation: vi.fn().mockResolvedValue({ campaigns: 0, sent: 0, skipped: 0, failed: 0 }) }))
vi.mock('@/server/meta-conversions', () => ({ runMetaConversions: vi.fn().mockResolvedValue({ queued: 0, sent: 0, skipped: 0, failed: 0 }) }))
vi.mock('@/server/unit-matches', () => ({ runUnitMatching: vi.fn().mockResolvedValue({ units: 0, matches: 0 }) }))
vi.mock('@/server/follow-ups/digest', () => ({ queueDailyDigests: vi.fn().mockResolvedValue(0) }))
vi.mock('@/server/reports/weekly', () => ({ queueWeeklyReports: vi.fn().mockResolvedValue(0) }))
vi.mock('@/server/webhooks/deliver', () => ({ processWebhookDeliveries: vi.fn().mockResolvedValue({ claimed: 0 }) }))
vi.mock('@/server/communications/communication.service', () => ({
  enqueueDueFollowUpReminders: vi.fn(),
  processPendingDeliveries: vi.fn(),
}))

function req(token?: string) {
  return new Request('http://localhost/api/cron/communications', {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
}

describe('communications cron', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getEnv).mockReturnValue({ CRON_SECRET: 'cron-secret' } as any)
    vi.mocked(enqueueDueFollowUpReminders).mockResolvedValue(2)
    vi.mocked(processPendingDeliveries).mockResolvedValue({
      claimed: 1,
      sent: 1,
      retried: 0,
      failed: 0,
    })
  })

  it('rejects missing or invalid secrets without leaking them', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await POST(req())).status).toBe(401)
    expect((await POST(req('wrong'))).status).toBe(401)
    vi.mocked(getEnv).mockReturnValue({ CRON_SECRET: undefined } as any)
    expect((await POST(req('cron-secret'))).status).toBe(500)
    expect(log.mock.calls.map((c) => JSON.stringify(c)).join(' ')).not.toContain('cron-secret')
    log.mockRestore()
  })

  it('enqueues reminders and processes both channels with a valid secret', async () => {
    const res = await POST(req('cron-secret'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      remindersQueued: 2,
      email: { sent: 1 },
      whatsapp: { sent: 1 },
    })
    expect(processPendingDeliveries).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'EMAIL' })
    )
    expect(processPendingDeliveries).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'WHATSAPP' })
    )
  })

  it('reports a failing step without stopping the others', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(processPendingDeliveries).mockRejectedValueOnce(new Error('smtp down'))
    const res = await POST(req('cron-secret'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: false, failedSteps: ['email delivery worker'], whatsapp: { sent: 1 } })
    log.mockRestore()
  })

  it('supports GET for Vercel Cron', async () => {
    const res = await GET(req('cron-secret'))
    expect(res.status).toBe(200)
  })
})
