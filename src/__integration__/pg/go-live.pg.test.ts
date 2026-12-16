import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { client } from '@/lib/prisma'
import { resetEnvCacheForTests } from '@/env'
import { getCronStatus, runCron } from '@/server/cron'
import { getSystemStatus } from '@/server/system-status'
import { GET as ready } from '@/app/api/health/ready/route'
import { GET as housekeeping } from '@/app/api/cron/housekeeping/route'
import { seedDomain, cleanup } from './seed'

const MINUTE = 60_000

beforeEach(async () => {
  vi.stubEnv('CRON_SECRET', 'cron-secret-for-tests-0123456789')
  resetEnvCacheForTests()
  await client.cronRun.deleteMany()
})

afterEach(async () => {
  vi.unstubAllEnvs()
  resetEnvCacheForTests()
  await client.cronRun.deleteMany()
  await cleanup()
})

const auth = (token: string) => new Request('http://localhost/api', { headers: { authorization: `Bearer ${token}` } })

describe('go-live: schedules and readiness (real PostgreSQL)', () => {
  it('records each scheduled run, its failures and its success count', async () => {
    await runCron('communications', async () => ({ ok: true, failedSteps: [] }))
    await runCron('communications', async () => ({ ok: true, failedSteps: [] }))
    let row = await client.cronRun.findUniqueOrThrow({ where: { name: 'communications' } })
    expect(row).toMatchObject({ lastOk: true, okCount: 2, lastError: null })
    expect(row.lastFinishedAt).not.toBeNull()

    await runCron('communications', async () => ({ ok: false, failedSteps: ['email delivery worker'] }))
    row = await client.cronRun.findUniqueOrThrow({ where: { name: 'communications' } })
    expect(row).toMatchObject({ lastOk: false, okCount: 2, lastError: 'failed steps: email delivery worker' })

    await expect(runCron('housekeeping', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    await expect(client.cronRun.findUniqueOrThrow({ where: { name: 'housekeeping' } })).resolves.toMatchObject({ lastOk: false, lastError: 'boom' })
  })

  it('marks a schedule stale when it never ran or stopped', async () => {
    const now = new Date()
    let status = await getCronStatus(now)
    expect(status.map((s) => [s.name, s.stale])).toEqual([['communications', true], ['housekeeping', true]])

    await runCron('communications', async () => ({}))
    status = await getCronStatus(now)
    expect(status.find((s) => s.name === 'communications')!.stale).toBe(false)
    status = await getCronStatus(new Date(now.getTime() + 11 * MINUTE))
    expect(status.find((s) => s.name === 'communications')!.stale).toBe(true)
  })

  it('housekeeping requires the cron secret and leaves a heartbeat', async () => {
    expect((await housekeeping(auth('wrong'))).status).toBe(401)
    const res = await housekeeping(auth('cron-secret-for-tests-0123456789'))
    expect(res.status).toBe(200)
    await expect(client.cronRun.findUniqueOrThrow({ where: { name: 'housekeeping' } })).resolves.toMatchObject({ lastOk: true, okCount: 1 })
  })

  it('reports stuck notifications and schedules, and hides details without the secret', async () => {
    const domain = await seedDomain()
    await client.communicationDelivery.create({
      data: {
        domainId: domain.id,
        channel: 'EMAIL',
        eventType: 'LEAD_CREATED',
        recipient: 'sales@example.com',
        templateKey: 'lead',
        idempotencyKey: `stuck-${domain.id}`,
        createdAt: new Date(Date.now() - 30 * MINUTE),
      },
    })

    const status = await getSystemStatus()
    expect(status.status).toBe('degraded')
    const byKey = Object.fromEntries(status.checks.map((c) => [c.key, c]))
    expect(byKey.database!.level).toBe('ok')
    expect(byKey.migrations).toMatchObject({ level: 'ok', detail: expect.stringMatching(/^Latest: \d{14}_\w+$/) })
    expect(byKey['cron:communications']).toMatchObject({ level: 'fail', detail: expect.stringContaining('Never ran') })
    expect(byKey.outbox).toMatchObject({ level: 'warn', detail: expect.stringContaining('1 waiting over 15 min (1 email') })

    const open = await ready(new Request('http://localhost/api/health/ready'))
    expect(open.status).toBe(200)
    expect(Object.keys(await open.json()).sort()).toEqual(['checkedAt', 'status'])

    const detailed = await ready(auth('cron-secret-for-tests-0123456789'))
    const body = await detailed.json()
    expect(body.checks.length).toBeGreaterThan(5)
    expect(JSON.stringify(body)).not.toContain('cron-secret-for-tests')
  })
})
