import { beforeEach, describe, expect, it, vi } from 'vitest'

const { afterMock, processPendingDeliveries } = vi.hoisted(() => ({
  afterMock: vi.fn(),
  processPendingDeliveries: vi.fn().mockResolvedValue({ claimed: 1 }),
}))
vi.mock('next/server', () => ({ after: (fn: () => Promise<void>) => afterMock(fn) }))
vi.mock('@/server/communications/communication.service', () => ({ processPendingDeliveries }))
vi.mock('@/lib/rate-limit', () => ({ getRedis: () => null }))

import { configFindings } from '@/server/preflight'
import { alertRecipients } from '@/server/system-status'
import { fingerprint } from '@/server/alerts'
import { flushDeliveriesAfterResponse } from '@/server/communications/flush'

/** Test URLs are assembled at runtime so no credential-shaped literal sits in the source. */
function pgUrl(host: string, query = '', password = 'placeholder', protocol = 'postgresql') {
  const url = new URL(`${protocol}://${host}/db${query}`)
  url.username = 'app'
  url.password = password
  return url.toString()
}

describe('configFindings', () => {
  const good = {
    NEXT_PUBLIC_APP_URL: 'https://chat.skyline.pk',
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_live_x',
    CLERK_SECRET_KEY: 'sk_live_x',
    DATABASE_URL: pgUrl('ep-a-pooler.neon.tech', '?sslmode=require'),
    DIRECT_URL: pgUrl('ep-a.neon.tech', '?sslmode=require'),
    ANTHROPIC_API_KEY: 'k',
    PLATFORM_ADMIN_EMAILS: 'me@example.com',
    CRON_SECRET: 'x'.repeat(40),
  }

  it('finds nothing in a good production setup', () => {
    expect(configFindings(good)).toEqual([])
  })

  it('flags test keys, http URLs, a pooled URL without DIRECT_URL and queue mode without a worker', () => {
    const areas = configFindings({
      ...good,
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      CLERK_SECRET_KEY: 'sk_test_x',
      DIRECT_URL: undefined,
      WHATSAPP_INBOUND_MODE: 'queue',
      CRON_SECRET: 'short',
    }).map((f) => `${f.level}:${f.area}`)
    expect(areas).toEqual(['fail:App URL', 'warn:Clerk', 'warn:Database', 'warn:WhatsApp', 'warn:Cron'])
  })

  it('never puts secret values in its messages', () => {
    const marker = `m${Date.now()}`
    const text = JSON.stringify(configFindings({ ...good, CLERK_SECRET_KEY: `sk_test_${marker}`, DATABASE_URL: pgUrl('ep-a.neon.tech', '', marker) }))
    expect(text).not.toContain(marker)
  })
})

describe('alerts', () => {
  it('sends to ALERT_EMAILS, falls back to admins, and can be switched off', () => {
    expect(alertRecipients({ ALERT_EMAILS: ' Ops@x.com, b@x.com ', PLATFORM_ADMIN_EMAILS: ['a@x.com'] })).toEqual(['ops@x.com', 'b@x.com'])
    expect(alertRecipients({ PLATFORM_ADMIN_EMAILS: ['a@x.com'] })).toEqual(['a@x.com'])
    expect(alertRecipients({ ALERT_EMAILS: 'OFF', PLATFORM_ADMIN_EMAILS: ['a@x.com'] })).toEqual([])
  })

  it('groups the same error with different ids and numbers', () => {
    expect(fingerprint('Lead 1f3c9a2b-1111-2222-3333-444455556666 failed after 3 tries')).toBe(
      fingerprint('Lead 9e8d7c6b-aaaa-bbbb-cccc-ddddeeeeffff failed after 12 tries')
    )
    expect(fingerprint('smtp failed')).not.toBe(fingerprint('pusher failed'))
  })
})

describe('flushDeliveriesAfterResponse', () => {
  beforeEach(() => {
    afterMock.mockReset()
    processPendingDeliveries.mockClear()
  })

  it('registers one flush per channel until it runs, then sends', async () => {
    flushDeliveriesAfterResponse('EMAIL')
    flushDeliveriesAfterResponse('EMAIL')
    flushDeliveriesAfterResponse('WHATSAPP')
    expect(afterMock).toHaveBeenCalledTimes(2)
    await afterMock.mock.calls[0]![0]()
    expect(processPendingDeliveries).toHaveBeenCalledWith({ channel: 'EMAIL', limit: 25 })
    // After the flush started, a new enqueue schedules a new one.
    flushDeliveriesAfterResponse('EMAIL')
    expect(afterMock).toHaveBeenCalledTimes(3)
  })

  it('does nothing outside a request', () => {
    afterMock.mockImplementation(() => {
      throw new Error('after() was called outside a request scope')
    })
    expect(() => flushDeliveriesAfterResponse('WHATSAPP')).not.toThrow()
  })
})
