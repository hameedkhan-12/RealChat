import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { GET, POST } from '@/app/api/webhooks/whatsapp/route'
import {
  onDisableWhatsApp,
  onGetLeadCommunications,
  onGetWhatsAppConfig,
  onSaveWhatsAppConfig,
} from '@/actions/communications'
import {
  getWhatsAppCredentials,
  sendAgentWhatsAppReply,
} from '@/server/communications/whatsapp/whatsapp.service'
import { processPendingDeliveries } from '@/server/communications/communication.service'
import { HttpError } from '@/lib/http'
import { resetEnvCacheForTests } from '@/env'
import { runMigrations, runOnce } from 'graphile-worker'
import { processInboundEvent } from '@/server/communications/whatsapp/inbound-events'
import { TASKS } from '@/server/jobs/queue'
import { setAgentProviderForTests } from '@/server/agent/run'
import { replyOnWhatsAppRooms } from '@/server/agent/whatsapp'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, seedLead, cleanup } from './seed'

const PHONE_ID = '123456789012345'
const WA_ID = '14155550100'
const APP_SECRET = 'test-app-secret'
const VERIFY_TOKEN = 'test-verify-token'
const ACCESS_TOKEN = 'EAAGk2longlivedtesttoken123456'

function setClerk(clerkId: string | null) {
  vi.mocked(currentUser).mockResolvedValue(clerkId ? ({ id: clerkId } as any) : null)
}

async function setupOwner(domainId: string, role: 'OWNER' | 'AGENT' = 'OWNER') {
  const user = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId, userId: user.id, role })
  setClerk(user.clerkId)
  return user
}

async function enableWhatsApp(domainId: string) {
  await client.domain.update({
    where: { id: domainId },
    data: { notificationEmails: ['sales@example.com'] },
  })
  return onSaveWhatsAppConfig(domainId, {
    phoneNumberId: PHONE_ID,
    businessAccountId: '987654321',
    displayPhoneNumber: '+14155550100',
    accessToken: ACCESS_TOKEN,
  })
}

function signedRequest(body: string, signature = true) {
  const sig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex')}`
  return new Request('http://localhost/api/webhooks/whatsapp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(signature ? { 'x-hub-signature-256': sig } : {}),
    },
    body,
  })
}

function inboundPayload(messageId: string, body = 'I am interested in a villa') {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: PHONE_ID },
              contacts: [{ wa_id: WA_ID, profile: { name: 'Jane' } }],
              messages: [
                { id: messageId, from: `+${WA_ID}`, type: 'text', text: { body } },
              ],
            },
          },
        ],
      },
    ],
  }
}

function statusPayload(messageId: string, status: string) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: PHONE_ID },
              statuses: [{ id: messageId, status, recipient_id: WA_ID }],
            },
          },
        ],
      },
    ],
  }
}

describe('WhatsApp Business Platform (real PostgreSQL)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    vi.stubEnv('WHATSAPP_APP_SECRET', APP_SECRET)
    vi.stubEnv('WHATSAPP_VERIFY_TOKEN', VERIFY_TOKEN)
    setClerk(null)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await cleanup()
    await client.$disconnect()
  })

  it('stores domain-scoped credentials encrypted and exposes only a safe view to OWNERs', async () => {
    const domain = await seedDomain()
    const owner = await setupOwner(domain.id)
    const saved = await enableWhatsApp(domain.id)
    if (!saved.ok) throw new Error(saved.error)
    expect((saved.data as any).isActive).toBe(true)

    const raw = await client.whatsAppConfig.findFirstOrThrow({ where: { domainId: domain.id } })
    expect(raw.accessTokenCiphertext).not.toContain(ACCESS_TOKEN)
    expect(raw.phoneNumberId).toBe(PHONE_ID)

    const view = await onGetWhatsAppConfig(domain.id)
    expect(view.ok).toBe(true)
    if (!view.ok) throw new Error(view.error)
    expect(JSON.stringify(view)).not.toContain(ACCESS_TOKEN)
    expect(view.data?.phoneNumberId).toBe(PHONE_ID)
    expect(await getWhatsAppCredentials(domain.id)).toMatchObject({ phoneNumberId: PHONE_ID })

    const agent = await seedUser({ email: `${uid()}@example.com` })
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    setClerk(agent.clerkId)
    const forbidden = await onGetWhatsAppConfig(domain.id)
    expect(forbidden.ok).toBe(false)
    expect((forbidden as any).error).toBe('FORBIDDEN')

    setClerk(owner.clerkId)
    const disabled = await onDisableWhatsApp(domain.id)
    expect(disabled.ok).toBe(true)
    expect(await getWhatsAppCredentials(domain.id)).toBeNull()
  })

  it('rejects unsigned and mismatched webhook verification requests', async () => {
    const body = JSON.stringify(inboundPayload('wamid.unsigned'))
    const unsigned = await POST(signedRequest(body, false))
    expect(unsigned.status).toBe(403)
    expect((await unsigned.json()).error).toBe('INVALID_SIGNATURE')

    const badToken = new Request(
      `http://localhost/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge-1`
    )
    expect((await GET(badToken)).status).toBe(403)
    const goodToken = new Request(
      `http://localhost/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=challenge-1`
    )
    const verified = await GET(goodToken)
    expect(verified.status).toBe(200)
    expect(await verified.text()).toBe('challenge-1')
  })

  it('creates one WhatsApp conversation and message per inbound event, idempotently', async () => {
    const domain = await seedDomain()
    await setupOwner(domain.id)
    await enableWhatsApp(domain.id)
    const body = JSON.stringify(inboundPayload('wamid.inbound.1'))

    const first = await POST(signedRequest(body))
    expect(first.status).toBe(200)
    expect((await first.json()).inboundMessages).toBe(1)

    const duplicate = await POST(signedRequest(body))
    expect(duplicate.status).toBe(200)
    expect((await duplicate.json()).duplicateMessages).toBe(1)

    const customers = await client.customer.findMany({
      where: { domainId: domain.id, phone: `+${WA_ID}` },
    })
    expect(customers).toHaveLength(1)
    const rooms = await client.chatRoom.findMany({
      where: { domainId: domain.id, channel: 'WHATSAPP', externalThreadId: WA_ID },
    })
    expect(rooms).toHaveLength(1)
    expect(rooms[0].status).toBe('WAITING_AGENT')
    const messages = await client.chatMessage.findMany({ where: { chatRoomId: rooms[0].id } })
    expect(messages).toHaveLength(1)
    expect(messages[0].senderType).toBe('VISITOR')
    expect(messages[0].idempotencyKey).toBe('wa-in:wamid.inbound.1')

    const alerts = await client.communicationDelivery.findMany({
      where: { domainId: domain.id, eventType: 'HANDOFF_REQUESTED' },
    })
    expect(alerts).toHaveLength(1)
    expect(alerts[0].recipient).toBe('sales@example.com')
  })

  it('with the AI agent on, starts new chats with the agent and sends its reply on WhatsApp', async () => {
    const domain = await seedDomain()
    await setupOwner(domain.id)
    await enableWhatsApp(domain.id)
    await client.chatBot.create({ data: { domainId: domain.id, aiAgentEnabled: true } })
    setAgentProviderForTests({
      name: 'fake',
      model: 'fake-model',
      start: () => ({
        next: async () => ({
          stop: 'end' as const,
          text: 'Assalam o Alaikum Jane! Villa kis area mein chahiye?',
          toolCalls: [],
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
          model: 'fake-model',
        }),
      }),
    })
    try {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.ai.1' }] }), { status: 200 }))
      vi.stubGlobal('fetch', fetchMock)

      const res = await POST(signedRequest(JSON.stringify(inboundPayload('wamid.inbound.ai'))))
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.inboundMessages).toBe(1)
      expect(body.agentRoomIds).toBeUndefined()

      const room = await client.chatRoom.findFirstOrThrow({ where: { domainId: domain.id, channel: 'WHATSAPP' } })
      expect(room.status).toBe('BOT')
      // The bot answers first: the team is not alerted for every message.
      expect(await client.communicationDelivery.count({ where: { domainId: domain.id, eventType: 'HANDOFF_REQUESTED' } })).toBe(0)

      // The route runs the reply after responding (detached outside Next).
      await vi.waitFor(async () => {
        const replies = await client.chatMessage.findMany({ where: { chatRoomId: room.id, kind: 'AI_AGENT' } })
        expect(replies).toHaveLength(1)
        expect(replies[0]).toMatchObject({ senderType: 'BOT', deliveryStatus: 'SENT', providerMessageId: 'wamid.ai.1' })
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // A retry with nothing new from the customer sends nothing.
      await replyOnWhatsAppRooms([room.id])
      expect(await client.chatMessage.count({ where: { chatRoomId: room.id, kind: 'AI_AGENT' } })).toBe(1)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      setAgentProviderForTests(undefined)
    }
  })

  it('stores every verified webhook as an InboundEvent and marks it processed inline', async () => {
    const domain = await seedDomain()
    await setupOwner(domain.id)
    await enableWhatsApp(domain.id)
    const body = JSON.stringify(inboundPayload(`wamid.${uid()}`))
    const sha = crypto.createHash('sha256').update(body).digest('hex')

    const res = await POST(signedRequest(body))
    expect(res.status).toBe(200)
    const events = await client.inboundEvent.findMany({ where: { bodySha256: sha } })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ provider: 'whatsapp', status: 'PROCESSED', attempts: 1 })
    expect(events[0].processedAt).toBeInstanceOf(Date)

    // Unsigned bodies are never stored.
    const unsigned = await POST(signedRequest(JSON.stringify(inboundPayload('wamid.x')), false))
    expect(unsigned.status).toBe(403)
    await client.inboundEvent.deleteMany({ where: { bodySha256: sha } })
  })

  it('in queue mode acknowledges at once and the worker processes the event', async () => {
    const connectionString = process.env.DATABASE_URL!
    await runMigrations({ connectionString })
    vi.stubEnv('WHATSAPP_INBOUND_MODE', 'queue')
    resetEnvCacheForTests()
    try {
      const domain = await seedDomain()
      await setupOwner(domain.id)
      await enableWhatsApp(domain.id)
      const messageId = `wamid.${uid()}`
      const body = JSON.stringify(inboundPayload(messageId))

      const res = await POST(signedRequest(body))
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true, queued: true })

      const sha = crypto.createHash('sha256').update(body).digest('hex')
      const event = await client.inboundEvent.findFirstOrThrow({ where: { bodySha256: sha } })
      expect(event.status).toBe('RECEIVED')
      const jobs = await client.$queryRaw<{ key: string }[]>`
        SELECT key FROM graphile_worker.jobs WHERE task_identifier = ${TASKS.whatsappInbound}`
      expect(jobs.map((j) => j.key)).toContain(`inbound:${event.id}`)
      expect(await client.chatMessage.count({ where: { idempotencyKey: `wa-in:${messageId}` } })).toBe(0)

      await runOnce({
        connectionString,
        taskList: {
          [TASKS.whatsappInbound]: async (payload) => {
            await processInboundEvent((payload as { eventId: string }).eventId)
          },
        },
      })

      expect(await client.chatMessage.count({ where: { idempotencyKey: `wa-in:${messageId}` } })).toBe(1)
      const done = await client.inboundEvent.findUniqueOrThrow({ where: { id: event.id } })
      expect(done).toMatchObject({ status: 'PROCESSED', attempts: 1 })
      // Re-running a processed event is a no-op.
      expect(await processInboundEvent(event.id)).toBeNull()
      await client.inboundEvent.delete({ where: { id: event.id } })
    } finally {
      vi.unstubAllEnvs()
      resetEnvCacheForTests()
    }
  })

  it('ignores webhooks for unconfigured phone numbers and resolves domain only from config', async () => {
    const domain = await seedDomain()
    await setupOwner(domain.id)
    const other = await seedDomain()
    await setupOwner(other.id)
    await client.whatsAppConfig.create({
      data: {
        domainId: domain.id,
        phoneNumberId: 'unknown-phone',
        accessTokenCiphertext: 'encrypted',
        isActive: true,
      },
    })
    const payload = inboundPayload('wamid.unknown')
    ;(payload.entry![0].changes![0].value as any).metadata.phone_number_id = '999999999'
    const res = await POST(signedRequest(JSON.stringify(payload)))
    expect(res.status).toBe(200)
    expect((await res.json()).skipped).toBe(1)
    expect(await client.chatRoom.count({ where: { domainId: other.id, channel: 'WHATSAPP' } })).toBe(0)
  })

  it('applies delivery and read status updates only inside the configured domain', async () => {
    const domain = await seedDomain()
    const owner = await setupOwner(domain.id)
    await enableWhatsApp(domain.id)
    const customer = await seedCustomer({ domainId: domain.id, phone: `+${WA_ID}` })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    await client.chatRoom.update({
      where: { id: room.id },
      data: { channel: 'WHATSAPP', externalThreadId: WA_ID },
    })
    const outbound = await client.chatMessage.create({
      data: {
        chatRoomId: room.id,
        message: 'Hello from agent',
        senderType: 'AGENT',
        providerMessageId: 'wamid.out.1',
        deliveryStatus: 'SENT',
      },
    })

    const notification = await client.communicationDelivery.create({
      data: {
        domainId: domain.id,
        channel: 'WHATSAPP',
        eventType: 'LEAD_ASSIGNED',
        recipient: WA_ID,
        templateKey: 'lead-assigned',
        idempotencyKey: `status:${uid()}`,
        status: 'SENT',
        providerMessageId: 'wamid.out.1',
      },
    })

    const delivered = await POST(signedRequest(JSON.stringify(statusPayload('wamid.out.1', 'delivered'))))
    expect(delivered.status).toBe(200)
    expect((await delivered.json()).statusUpdates).toBe(1)
    expect(
      (await client.chatMessage.findUniqueOrThrow({ where: { id: outbound.id } })).deliveryStatus
    ).toBe('DELIVERED')
    expect(
      (await client.communicationDelivery.findUniqueOrThrow({ where: { id: notification.id } })).status
    ).toBe('DELIVERED')

    const read = await POST(signedRequest(JSON.stringify(statusPayload('wamid.out.1', 'read'))))
    expect(read.status).toBe(200)
    expect(
      (await client.chatMessage.findUniqueOrThrow({ where: { id: outbound.id } })).deliveryStatus
    ).toBe('READ')
    expect(
      (await client.communicationDelivery.findUniqueOrThrow({ where: { id: notification.id } })).status
    ).toBe('READ')
    expect(owner.id).toBeTruthy()
  })

  it('sends agent replies only inside the 24h window and records provider acceptance', async () => {
    const domain = await seedDomain()
    await setupOwner(domain.id)
    await enableWhatsApp(domain.id)
    const customer = await seedCustomer({ domainId: domain.id, phone: `+${WA_ID}` })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE' })
    await client.chatRoom.update({
      where: { id: room.id },
      data: { channel: 'WHATSAPP', externalThreadId: WA_ID },
    })
    await client.chatMessage.create({
      data: {
        chatRoomId: room.id,
        message: 'I need details',
        senderType: 'VISITOR',
        createdAt: new Date(Date.now() - 60_000),
      },
    })
    const reply = await client.chatMessage.create({
      data: {
        chatRoomId: room.id,
        message: 'Sure, here are the details',
        senderType: 'AGENT',
        deliveryStatus: 'QUEUED',
      },
    })

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ messages: [{ id: 'wamid.reply.1' }] }), { status: 200 })
    )
    vi.stubGlobal('fetch', fetchMock)

    const sent = await sendAgentWhatsAppReply({
      domainId: domain.id,
      roomId: room.id,
      messageId: reply.id,
      content: 'Sure, here are the details',
    })
    expect(sent.accepted).toBe(true)
    const updated = await client.chatMessage.findUniqueOrThrow({ where: { id: reply.id } })
    expect(updated.deliveryStatus).toBe('SENT')
    expect(updated.providerMessageId).toBe('wamid.reply.1')

    await client.chatMessage.updateMany({
      where: { chatRoomId: room.id, senderType: 'VISITOR' },
      data: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })
    await expect(
      sendAgentWhatsAppReply({
        domainId: domain.id,
        roomId: room.id,
        messageId: reply.id,
        content: 'Still there?',
      })
    ).rejects.toMatchObject({ code: 'WHATSAPP_WINDOW_CLOSED' } satisfies Partial<HttpError>)
    vi.unstubAllGlobals()
  })

  it('renders approved templates through the WhatsApp delivery channel', async () => {
    const domain = await seedDomain()
    const owner = await setupOwner(domain.id)
    await enableWhatsApp(domain.id)
    const customer = await seedCustomer({
      domainId: domain.id,
      email: 'jane@example.com',
      phone: `+${WA_ID}`,
      name: 'Jane',
    })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    const lead = await seedLead({ domainId: domain.id, customerId: customer.id, roomId: room.id })
    await client.communicationDelivery.create({
      data: {
        domainId: domain.id,
        leadId: lead.id,
        channel: 'WHATSAPP',
        eventType: 'LEAD_CREATED',
        recipient: WA_ID,
        templateKey: 'lead-created',
        idempotencyKey: `wa:${uid()}`,
      },
    })

    let seen: unknown = null
    const result = await processPendingDeliveries({
      channel: 'WHATSAPP',
      sender: async ({ rendered }) => {
        seen = rendered
        return { status: 'ACCEPTED', providerMessageId: 'wamid.notify.1' }
      },
    })
    expect(result.sent).toBe(1)
    expect(seen).toMatchObject({ channel: 'WHATSAPP' })
    expect((seen as any).content.templateName).toBe('lead_alert')
    expect((seen as any).content.parameters[0]).toBe('Jane')
    const delivery = await client.communicationDelivery.findFirstOrThrow({
      where: { domainId: domain.id, channel: 'WHATSAPP' },
    })
    expect(delivery.status).toBe('SENT')
    expect(delivery.providerMessageId).toBe('wamid.notify.1')

    setClerk(owner.clerkId)
    const history = await onGetLeadCommunications(lead.id)
    expect(history.ok).toBe(true)
    expect(JSON.stringify(history)).not.toContain(ACCESS_TOKEN)
  })
})
