import http from 'http'
import type { AddressInfo } from 'net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { resetEnvCacheForTests } from '@/env'
import { ensureLeadForRoomStandalone, changeLeadStatus } from '@/server/leads'
import { processWebhookDeliveries, MAX_ATTEMPTS, type WebhookSender } from '@/server/webhooks/deliver'
import { verifyWebhookSignature } from '@/server/webhooks/signing'
import {
  onCreateWebhookEndpoint,
  onListWebhookEndpoints,
  onRetryWebhookDelivery,
  onSendTestWebhook,
} from '@/actions/webhooks'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, cleanup } from './seed'

async function ownerDomain() {
  const domain = await seedDomain({ name: 'Webhook Realty' })
  const owner = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as never)
  return { domain, owner }
}

async function roomWithAnswers(domainId: string) {
  const customer = await seedCustomer({ domainId, name: 'Ayesha', phone: '+923001234567' })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'BOT' })
  await client.chatRoom.update({ where: { id: room.id }, data: { pageUrl: 'https://example.com/dha-phase-6', utm: { utm_source: 'facebook' } } })
  await client.customerResponses.create({
    data: { roomId: room.id, customerId: customer.id, stepKey: 'budget', question: 'Your budget?', answered: '2-3 crore' },
  })
  return { customer, room }
}

function recorder(status = 200) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = []
  const send: WebhookSender = async (req) => {
    calls.push(req)
    return { ok: status >= 200 && status < 300, statusCode: status, error: status >= 300 ? `HTTP ${status}` : null }
  }
  return { calls, send }
}

describe('CRM webhooks (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetEnvCacheForTests()
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    resetEnvCacheForTests()
    await cleanup()
  })

  it('creates endpoints with a one-time secret and refuses unsafe URLs', async () => {
    const { domain } = await ownerDomain()
    await expect(onCreateWebhookEndpoint(domain.id, { url: 'http://crm.example.com', events: ['lead.created'] })).resolves.toMatchObject({
      ok: false,
      error: 'WEBHOOK_URL_NOT_HTTPS',
    })
    await expect(onCreateWebhookEndpoint(domain.id, { url: 'https://169.254.169.254/latest', events: ['lead.created'] })).resolves.toMatchObject({
      ok: false,
      error: 'WEBHOOK_URL_PRIVATE',
    })
    const created = await onCreateWebhookEndpoint(domain.id, { url: 'https://crm.example.com/hook', events: ['lead.created', 'lead.created'] })
    expect(created).toMatchObject({ ok: true, data: { endpoint: { events: ['lead.created'] } } })
    const secret = (created as any).data.secret as string
    expect(secret).toMatch(/^whsec_/)
    const stored = await client.webhookEndpoint.findFirstOrThrow({ where: { domainId: domain.id } })
    expect(stored.secretCiphertext).not.toContain(secret)
    const listed = await onListWebhookEndpoints(domain.id)
    expect(JSON.stringify(listed)).not.toContain('secretCiphertext')
    expect(JSON.stringify(listed)).not.toContain(secret)
  })

  it('sends a signed lead.created snapshot once, with the answers and source', async () => {
    const { domain } = await ownerDomain()
    const created = await onCreateWebhookEndpoint(domain.id, { url: 'https://crm.example.com/hook', events: ['lead.created'] })
    const secret = (created as any).data.secret as string
    const other = await onCreateWebhookEndpoint(domain.id, { url: 'https://other.example.com/hook', events: ['booking.created'] })
    expect(other.ok).toBe(true)

    const { room } = await roomWithAnswers(domain.id)
    const lead = await ensureLeadForRoomStandalone(room.id)
    await ensureLeadForRoomStandalone(room.id) // repeated calls add nothing
    expect(await client.webhookDelivery.count({ where: { domainId: domain.id } })).toBe(1)

    const { calls, send } = recorder()
    const result = await processWebhookDeliveries({ send })
    expect(result).toMatchObject({ claimed: 1, sent: 1 })
    expect(calls).toHaveLength(1)
    const [call] = calls
    expect(call.url).toBe('https://crm.example.com/hook')
    expect(call.headers['X-RealChat-Event']).toBe('lead.created')
    expect(verifyWebhookSignature(secret, call.headers['X-RealChat-Signature'], call.body)).toBe(true)
    const body = JSON.parse(call.body)
    expect(body).toMatchObject({
      type: 'lead.created',
      apiVersion: '2026-12-14',
      domain: { id: domain.id, name: 'Webhook Realty' },
      data: {
        lead: {
          id: lead!.id,
          status: 'NEW',
          contact: { name: 'Ayesha', phone: '+923001234567' },
          answers: [{ key: 'budget', question: 'Your budget?', answer: '2-3 crore' }],
          source: { pageUrl: 'https://example.com/dha-phase-6', utm: { utm_source: 'facebook' } },
        },
      },
    })
    expect(body.data.lead.conversationUrl).toMatch(new RegExp(`/conversations/${room.id}$`))
    expect(await client.webhookDelivery.findFirstOrThrow({ where: { domainId: domain.id } })).toMatchObject({
      status: 'SUCCEEDED',
      lastStatusCode: 200,
    })
    // Nothing left to send.
    expect(await processWebhookDeliveries({ send })).toMatchObject({ claimed: 0 })
  })

  it('emits lead.status_changed with the change', async () => {
    const { domain, owner } = await ownerDomain()
    await onCreateWebhookEndpoint(domain.id, { url: 'https://crm.example.com/hook', events: ['lead.status_changed'] })
    const { room } = await roomWithAnswers(domain.id)
    const lead = await ensureLeadForRoomStandalone(room.id)
    await changeLeadStatus({ leadId: lead!.id, domainId: domain.id, actorUserId: owner.id, role: 'OWNER', status: 'CONTACTED', note: 'Called' })
    const { calls, send } = recorder()
    await processWebhookDeliveries({ send })
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].body).data).toMatchObject({
      lead: { status: 'CONTACTED' },
      change: { from: 'NEW', to: 'CONTACTED', note: 'Called' },
    })
  })

  it('retries with backoff, gives up after the last attempt and can be retried by hand', async () => {
    const { domain } = await ownerDomain()
    await onCreateWebhookEndpoint(domain.id, { url: 'https://crm.example.com/hook', events: ['lead.created'] })
    const { room } = await roomWithAnswers(domain.id)
    await ensureLeadForRoomStandalone(room.id)
    const { send } = recorder(503)

    let now = new Date()
    const first = await processWebhookDeliveries({ send, now })
    expect(first).toMatchObject({ claimed: 1, retried: 1 })
    let delivery = await client.webhookDelivery.findFirstOrThrow({ where: { domainId: domain.id } })
    expect(delivery).toMatchObject({ status: 'PENDING', attempts: 1, lastStatusCode: 503, lastError: 'HTTP 503' })
    expect(delivery.nextAttemptAt!.getTime() - now.getTime()).toBe(60_000)

    // Not due yet.
    expect(await processWebhookDeliveries({ send, now: new Date(now.getTime() + 30_000) })).toMatchObject({ claimed: 0 })

    for (let i = 2; i <= MAX_ATTEMPTS; i += 1) {
      now = new Date(now.getTime() + 2 * 86_400_000)
      await processWebhookDeliveries({ send, now })
    }
    delivery = await client.webhookDelivery.findFirstOrThrow({ where: { domainId: domain.id } })
    expect(delivery).toMatchObject({ status: 'FAILED', attempts: MAX_ATTEMPTS, nextAttemptAt: null })

    await expect(onRetryWebhookDelivery(domain.id, delivery.id)).resolves.toMatchObject({ ok: true })
    const ok = recorder(204)
    expect(await processWebhookDeliveries({ send: ok.send, now: new Date(now.getTime() + 1) })).toMatchObject({ sent: 1 })
    const endpoint = await client.webhookEndpoint.findFirstOrThrow({ where: { domainId: domain.id } })
    expect(endpoint).toMatchObject({ consecutiveFailures: 0, isActive: true })
  })

  it('switches an endpoint off when the receiver answers 410 Gone', async () => {
    const { domain } = await ownerDomain()
    await onCreateWebhookEndpoint(domain.id, { url: 'https://crm.example.com/hook', events: ['lead.created'] })
    const { room } = await roomWithAnswers(domain.id)
    await ensureLeadForRoomStandalone(room.id)
    await processWebhookDeliveries({ send: recorder(410).send })
    expect(await client.webhookEndpoint.findFirstOrThrow({ where: { domainId: domain.id } })).toMatchObject({
      isActive: false,
      disabledReason: 'ENDPOINT_GONE',
    })
    expect(await client.webhookDelivery.findFirstOrThrow({ where: { domainId: domain.id } })).toMatchObject({ status: 'FAILED' })
  })

  it('delivers a signed test event over real HTTP', async () => {
    vi.stubEnv('WEBHOOKS_ALLOW_PRIVATE_URLS', 'true')
    resetEnvCacheForTests()
    const received: { headers: http.IncomingHttpHeaders; body: string }[] = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        received.push({ headers: req.headers, body })
        res.writeHead(202).end()
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      const { domain } = await ownerDomain()
      const port = (server.address() as AddressInfo).port
      const created = await onCreateWebhookEndpoint(domain.id, { url: `http://127.0.0.1:${port}/hook`, events: ['lead.created'] })
      const { endpoint, secret } = (created as any).data
      const res = await onSendTestWebhook(domain.id, endpoint.id)
      expect(res).toMatchObject({ ok: true, data: { ok: true, statusCode: 202 } })
      expect(received).toHaveLength(1)
      expect(received[0].headers['x-realchat-event']).toBe('ping')
      expect(verifyWebhookSignature(secret, String(received[0].headers['x-realchat-signature']), received[0].body)).toBe(true)

      // With private targets disallowed again, the same endpoint is refused at send time.
      vi.stubEnv('WEBHOOKS_ALLOW_PRIVATE_URLS', 'false')
      resetEnvCacheForTests()
      const blocked = await onSendTestWebhook(domain.id, endpoint.id)
      expect(blocked).toMatchObject({ ok: true, data: { ok: false, error: 'WEBHOOK_URL_PRIVATE' } })
      expect(received).toHaveLength(1)
    } finally {
      await new Promise((r) => server.close(r))
    }
  })
})
