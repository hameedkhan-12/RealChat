import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { resetEnvCacheForTests } from '@/env'
import { onSaveWhatsAppConfig } from '@/actions/communications'
import {
  onGetChatMessages,
  onGetWhatsAppComposer,
  onOwnerSendMessage,
  onReactToMessage,
} from '@/actions/conversation'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, cleanup } from './seed'

const WA_ID = '14155550133'

function setClerk(clerkId: string | null) {
  vi.mocked(currentUser).mockResolvedValue(clerkId ? ({ id: clerkId } as never) : null)
}

async function whatsappRoom() {
  const domain = await seedDomain()
  const owner = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  setClerk(owner.clerkId)
  const waba = String(800000000 + Math.floor(Math.random() * 1e8))
  const saved = await onSaveWhatsAppConfig(domain.id, {
    phoneNumberId: String(Date.now()) + String(Math.floor(Math.random() * 1000)),
    businessAccountId: waba,
    accessToken: 'EAAGk2longlivedtesttoken123456',
  })
  if (!saved.ok) throw new Error(saved.error)
  const channel = await client.channel.findFirstOrThrow({ where: { whatsAppConfigId: saved.data.id } })
  const customer = await seedCustomer({ domainId: domain.id, phone: `+${WA_ID}` })
  const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE', assignedToUserId: owner.id })
  await client.chatRoom.update({
    where: { id: room.id },
    data: { channel: 'WHATSAPP', externalThreadId: WA_ID, channelId: channel.id },
  })
  return { domain, owner, room, waba }
}

describe('WhatsApp inbox actions (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('WHATSAPP_APP_SECRET', 'test-app-secret')
    vi.stubEnv('WHATSAPP_VERIFY_TOKEN', 'test-verify-token')
    resetEnvCacheForTests()
    setClerk(null)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    resetEnvCacheForTests()
    await cleanup()
    await client.$disconnect()
  })

  it('loads the latest messages with their content and reactions', async () => {
    const { room } = await whatsappRoom()
    const base = Date.now() - 3_600_000
    await client.chatMessage.createMany({
      data: Array.from({ length: 60 }, (_, i) => ({
        chatRoomId: room.id,
        message: `m${i}`,
        senderType: 'VISITOR' as const,
        createdAt: new Date(base + i * 1000),
      })),
    })
    await client.chatMessage.create({
      data: {
        chatRoomId: room.id,
        message: 'Plot photo',
        kind: 'image',
        senderType: 'VISITOR',
        createdAt: new Date(base + 61_000),
        metadata: {
          channel: 'WHATSAPP',
          waId: WA_ID,
          content: { kind: 'image', text: 'Plot photo', media: { id: '31337' } },
          reactions: { agent: '👍' },
        },
      },
    })
    const res = await onGetChatMessages(room.id)
    expect(res.ok).toBe(true)
    const page = (res as any).data[0]
    // The latest 50, oldest first: m11 ... m59, then the photo.
    expect(page.message).toHaveLength(50)
    expect(page.message[0].message).toBe('m11')
    expect(page.hasOlder).toBe(true)
    const last = page.message.at(-1)
    expect(last).toMatchObject({ kind: 'image', content: { media: { id: '31337' } }, reactions: { agent: '👍' } })
    // Only display metadata reaches the client.
    expect(last).not.toHaveProperty('metadata')
    expect(JSON.stringify(last)).not.toContain(WA_ID)
  })

  it('refuses free text after the window without storing a message, and lists the room’s templates', async () => {
    const { domain, room, waba } = await whatsappRoom()
    await client.chatMessage.create({
      data: { chatRoomId: room.id, message: 'hi', senderType: 'VISITOR', createdAt: new Date(Date.now() - 2 * 86_400_000) },
    })
    await client.whatsAppTemplate.createMany({
      data: [
        { domainId: domain.id, businessAccountId: waba, metaTemplateId: '1', name: 'follow_up', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hi {{1}}' }] },
        { domainId: domain.id, businessAccountId: waba, metaTemplateId: '2', name: 'draft', language: 'en', category: 'UTILITY', status: 'PENDING', components: [] },
        { domainId: domain.id, businessAccountId: '999999999', metaTemplateId: '3', name: 'other_waba', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [] },
      ],
    })

    const composer = await onGetWhatsAppComposer(room.id)
    expect(composer).toMatchObject({ ok: true, data: { window: { open: false } } })
    expect((composer as any).data.templates.map((t: any) => [t.name, t.needs.body])).toEqual([['follow_up', ['1']]])

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const before = await client.chatMessage.count({ where: { chatRoomId: room.id } })
    const res = await onOwnerSendMessage(domain.id, room.id, 'Are you still interested?')
    expect(res).toMatchObject({ ok: false, error: 'WHATSAPP_WINDOW_CLOSED', status: 409 })
    expect(await client.chatMessage.count({ where: { chatRoomId: room.id } })).toBe(before)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends media from the dashboard and reacts to a customer message', async () => {
    const { domain, room } = await whatsappRoom()
    const inbound = await client.chatMessage.create({
      data: { chatRoomId: room.id, message: 'Brochure please', senderType: 'VISITOR', providerMessageId: 'wamid.in.1' },
    })
    const bodies: any[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_u: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string))
        return Response.json({ messages: [{ id: `wamid.out.${bodies.length}` }] })
      })
    )

    const sent = await onOwnerSendMessage(domain.id, room.id, '', {
      whatsapp: { type: 'media', kind: 'document', link: 'https://cdn.example.com/brochure.pdf', caption: 'Our brochure', filename: 'brochure.pdf' },
      replyToMessageId: inbound.id,
    })
    expect(sent).toMatchObject({ ok: true, data: { whatsapp: { accepted: true } } })
    expect(bodies[0]).toMatchObject({
      type: 'document',
      document: { link: 'https://cdn.example.com/brochure.pdf', caption: 'Our brochure', filename: 'brochure.pdf' },
      context: { message_id: 'wamid.in.1' },
    })
    const stored = await client.chatMessage.findFirstOrThrow({ where: { chatRoomId: room.id, senderType: 'AGENT' } })
    expect(stored).toMatchObject({ kind: 'document', message: 'Our brochure', deliveryStatus: 'SENT' })

    const reacted = await onReactToMessage(domain.id, room.id, inbound.id, '🙏')
    expect(reacted.ok).toBe(true)
    expect(bodies[1]).toMatchObject({ type: 'reaction', reaction: { message_id: 'wamid.in.1', emoji: '🙏' } })
    expect((await client.chatMessage.findUniqueOrThrow({ where: { id: inbound.id } })).metadata).toMatchObject({
      reactions: { agent: '🙏' },
    })
  })
})
