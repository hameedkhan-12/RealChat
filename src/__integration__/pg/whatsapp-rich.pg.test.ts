import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { POST as webhook } from '@/app/api/webhooks/whatsapp/route'
import { POST as agentMessage } from '@/app/api/agent/message/route'
import { POST as agentReaction } from '@/app/api/agent/reaction/route'
import { GET as media } from '@/app/api/whatsapp/media/[mediaId]/route'
import { onSaveWhatsAppConfig } from '@/actions/communications'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, cleanup } from './seed'

const APP_SECRET = 'test-app-secret'
const WA_ID = '14155550111'

function setClerk(clerkId: string | null) {
  vi.mocked(currentUser).mockResolvedValue(clerkId ? ({ id: clerkId } as never) : null)
}

function signed(body: unknown) {
  const raw = JSON.stringify(body)
  const sig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`
  return new Request('http://localhost/api/webhooks/whatsapp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
    body: raw,
  })
}

function json(url: string, body: unknown) {
  return new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

async function setup() {
  const phoneNumberId = String(Date.now()) + String(Math.floor(Math.random() * 1000))
  const domain = await seedDomain()
  const owner = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  setClerk(owner.clerkId)
  const saved = await onSaveWhatsAppConfig(domain.id, {
    phoneNumberId,
    businessAccountId: '987654321',
    displayPhoneNumber: '+14155550100',
    accessToken: 'EAAGk2longlivedtesttoken123456',
  })
  if (!saved.ok) throw new Error(saved.error)
  return { domain, owner, phoneNumberId }
}

function payload(phoneNumberId: string, messages: unknown[], statuses?: unknown[]) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: phoneNumberId },
              contacts: [{ wa_id: WA_ID, profile: { name: 'Sara' } }],
              messages,
              ...(statuses ? { statuses } : {}),
            },
          },
        ],
      },
    ],
  }
}

describe('WhatsApp rich messages (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('WHATSAPP_APP_SECRET', APP_SECRET)
    vi.stubEnv('WHATSAPP_VERIFY_TOKEN', 'test-verify-token')
    setClerk(null)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await cleanup()
    await client.$disconnect()
  })

  it('stores media, location and interactive replies with their structured content', async () => {
    const { domain, phoneNumberId } = await setup()
    const ids = { image: `wamid.${uid()}`, loc: `wamid.${uid()}`, reply: `wamid.${uid()}` }
    const res = await webhook(
      signed(
        payload(phoneNumberId, [
          { id: ids.image, from: WA_ID, type: 'image', image: { id: '555001', mime_type: 'image/jpeg', caption: 'Plot' } },
          { id: ids.loc, from: WA_ID, type: 'location', location: { latitude: 24.8, longitude: 67.0, name: 'Gate 2' } },
          {
            id: ids.reply,
            from: WA_ID,
            type: 'interactive',
            interactive: { type: 'button_reply', button_reply: { id: 'visit', title: 'Book a visit' } },
            context: { id: 'wamid.ours' },
          },
        ])
      )
    )
    expect(res.status).toBe(200)
    expect((await res.json()).inboundMessages).toBe(3)

    const rows = await client.chatMessage.findMany({
      where: { chatRoom: { domainId: domain.id }, providerMessageId: { in: Object.values(ids) } },
      orderBy: { createdAt: 'asc' },
    })
    const byId = Object.fromEntries(rows.map((r) => [r.providerMessageId, r]))
    expect(byId[ids.image]).toMatchObject({ kind: 'image', message: 'Plot' })
    expect((byId[ids.image].metadata as any).content.media).toMatchObject({ id: '555001', mimeType: 'image/jpeg' })
    expect(byId[ids.loc]).toMatchObject({ kind: 'location', message: '[Location] Gate 2' })
    expect(byId[ids.reply]).toMatchObject({ kind: 'interactive_reply', message: 'Book a visit' })
    expect((byId[ids.reply].metadata as any).content).toMatchObject({ replyId: 'visit', contextMessageId: 'wamid.ours' })
  })

  it('applies customer reactions to the target message and removes them', async () => {
    const { domain, phoneNumberId } = await setup()
    const customer = await seedCustomer({ domainId: domain.id, phone: `+${WA_ID}` })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    await client.chatRoom.update({ where: { id: room.id }, data: { channel: 'WHATSAPP', externalThreadId: WA_ID } })
    const ours = await client.chatMessage.create({
      data: { chatRoomId: room.id, message: 'Price list attached', senderType: 'AGENT', providerMessageId: 'wamid.price' },
    })

    const react = (emoji: string) =>
      webhook(
        signed(
          payload(phoneNumberId, [
            { id: `wamid.${uid()}`, from: WA_ID, type: 'reaction', reaction: { message_id: 'wamid.price', emoji } },
          ])
        )
      )
    expect((await (await react('❤️')).json()).reactions).toBe(1)
    expect((await client.chatMessage.findUniqueOrThrow({ where: { id: ours.id } })).metadata).toMatchObject({
      reactions: { customer: '❤️' },
    })
    await react('')
    expect((await client.chatMessage.findUniqueOrThrow({ where: { id: ours.id } })).metadata).toEqual({ reactions: {} })
    // Reactions never add a message.
    expect(await client.chatMessage.count({ where: { chatRoomId: room.id } })).toBe(1)
  })

  it('never moves a delivery status backwards when Meta sends them out of order', async () => {
    const { domain, phoneNumberId } = await setup()
    const customer = await seedCustomer({ domainId: domain.id, phone: `+${WA_ID}` })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    await client.chatRoom.update({ where: { id: room.id }, data: { channel: 'WHATSAPP', externalThreadId: WA_ID } })
    const providerMessageId = `wamid.${uid()}`
    const msg = await client.chatMessage.create({
      data: { chatRoomId: room.id, message: 'Hi', senderType: 'AGENT', providerMessageId, deliveryStatus: 'SENT' },
    })
    const status = (s: string) =>
      webhook(signed(payload(phoneNumberId, [], [{ id: providerMessageId, status: s, recipient_id: WA_ID }])))

    await status('read')
    const late = await (await status('delivered')).json()
    expect(late.statusUpdates).toBe(1)
    expect((await client.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).deliveryStatus).toBe('READ')
    await status('failed')
    await status('sent')
    expect((await client.chatMessage.findUniqueOrThrow({ where: { id: msg.id } })).deliveryStatus).toBe('FAILED')
  })

  it('proxies inbound media only for members of the room’s workspace', async () => {
    const { domain, owner, phoneNumberId } = await setup()
    await webhook(
      signed(
        payload(phoneNumberId, [
          { id: `wamid.${uid()}`, from: WA_ID, type: 'image', image: { id: '777001', mime_type: 'image/png' } },
        ])
      )
    )
    const room = await client.chatRoom.findFirstOrThrow({ where: { domainId: domain.id, channel: 'WHATSAPP' } })

    const fetchMock = vi.fn(async (url: string | URL) =>
      String(url).startsWith('https://graph.facebook.com/')
        ? Response.json({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=777001', mime_type: 'image/png' })
        : new Response('PNGDATA', { headers: { 'content-type': 'image/png', 'content-length': '7' } })
    )
    vi.stubGlobal('fetch', fetchMock)
    const get = (mediaId: string, roomId = room.id) =>
      media(new Request(`http://localhost/api/whatsapp/media/${mediaId}?roomId=${roomId}`), {
        params: Promise.resolve({ mediaId }),
      })

    setClerk(owner.clerkId)
    const ok = await get('777001')
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('image/png')
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await ok.text()).toBe('PNGDATA')

    // A media id that no message in this room references is not served.
    expect((await get('999999')).status).toBe(404)
    expect((await get('abc')).status).toBe(400)

    // A member of another workspace cannot read it.
    const other = await seedDomain()
    const stranger = await seedUser({ email: `${uid()}@example.com` })
    await seedDomainMember({ domainId: other.id, userId: stranger.id, role: 'OWNER' })
    setClerk(stranger.clerkId)
    expect((await get('777001')).status).toBe(403)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('sends interactive messages, quotes and reactions from the agent API', async () => {
    const { domain, owner } = await setup()
    const customer = await seedCustomer({ domainId: domain.id, phone: `+${WA_ID}` })
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'LIVE',
      assignedToUserId: owner.id,
    })
    await client.chatRoom.update({ where: { id: room.id }, data: { channel: 'WHATSAPP', externalThreadId: WA_ID } })
    const inbound = await client.chatMessage.create({
      data: { chatRoomId: room.id, message: 'When can I visit?', senderType: 'VISITOR', providerMessageId: 'wamid.ask' },
    })

    const bodies: any[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string))
        return Response.json({ messages: [{ id: `wamid.out.${bodies.length}` }] })
      })
    )
    setClerk(owner.clerkId)

    const res = await agentMessage(
      json('http://localhost/api/agent/message', {
        domainId: domain.id,
        chatRoomId: room.id,
        replyToMessageId: inbound.id,
        whatsapp: {
          type: 'interactive',
          interactive: {
            kind: 'buttons',
            body: 'Pick a slot',
            buttons: [
              { id: 'sat', title: 'Saturday' },
              { id: 'sun', title: 'Sunday' },
            ],
          },
        },
      })
    )
    expect(res.status).toBe(200)
    const sent = (await res.json()).message
    expect(bodies[0]).toMatchObject({
      type: 'interactive',
      to: WA_ID,
      context: { message_id: 'wamid.ask' },
      interactive: { type: 'button', body: { text: 'Pick a slot' } },
    })
    const stored = await client.chatMessage.findUniqueOrThrow({ where: { id: sent.id } })
    expect(stored).toMatchObject({ kind: 'interactive', message: 'Pick a slot\n• Saturday\n• Sunday', deliveryStatus: 'SENT' })

    // Invalid interactive payloads are refused before any provider call.
    const bad = await agentMessage(
      json('http://localhost/api/agent/message', {
        domainId: domain.id,
        chatRoomId: room.id,
        whatsapp: {
          type: 'interactive',
          interactive: { kind: 'buttons', body: 'x', buttons: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] },
        },
      })
    )
    expect(bad.status).toBe(400)
    expect((await bad.json()).error).toBe('INTERACTIVE_ID_DUPLICATE')
    expect(bodies).toHaveLength(1)

    const reacted = await agentReaction(
      json('http://localhost/api/agent/reaction', {
        domainId: domain.id,
        chatRoomId: room.id,
        messageId: inbound.id,
        emoji: '👍',
      })
    )
    expect(reacted.status).toBe(200)
    expect(bodies[1]).toMatchObject({ type: 'reaction', reaction: { message_id: 'wamid.ask', emoji: '👍' } })
    expect((await client.chatMessage.findUniqueOrThrow({ where: { id: inbound.id } })).metadata).toMatchObject({
      reactions: { agent: '👍' },
    })
  })
})
