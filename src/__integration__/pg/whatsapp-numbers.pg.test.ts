import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { resetEnvCacheForTests } from '@/env'
import { POST as webhook } from '@/app/api/webhooks/whatsapp/route'
import { POST as agentMessage } from '@/app/api/agent/message/route'
import {
  onCompleteEmbeddedSignup,
  onListWhatsAppNumbers,
  onRetryWhatsAppRegistration,
  onSaveWhatsAppConfig,
  onSetDefaultWhatsAppNumber,
} from '@/actions/communications'
import { getWhatsAppCredentials } from '@/server/communications/whatsapp/whatsapp.service'
import { uid, seedDomain, seedUser, seedDomainMember, cleanup } from './seed'

const APP_SECRET = 'test-app-secret'
const APP_ID = '1234567890123'
const TOKEN = 'EAAGk2longlivedtesttoken123456'

const metaId = () => String(Date.now()).slice(-9) + String(Math.floor(Math.random() * 1e6)).padStart(6, '0')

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

const inbound = (phoneNumberId: string, waId: string, text: string) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      changes: [
        {
          field: 'messages',
          value: {
            metadata: { phone_number_id: phoneNumberId },
            contacts: [{ wa_id: waId, profile: { name: 'Omar' } }],
            messages: [{ id: `wamid.${uid()}`, from: waId, type: 'text', text: { body: text } }],
          },
        },
      ],
    },
  ],
})

async function owner() {
  const domain = await seedDomain()
  const user = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId: domain.id, userId: user.id, role: 'OWNER' })
  setClerk(user.clerkId)
  return { domain, user }
}

async function addNumber(domainId: string, businessAccountId = metaId()) {
  const phoneNumberId = metaId()
  const saved = await onSaveWhatsAppConfig(domainId, {
    phoneNumberId,
    businessAccountId,
    displayPhoneNumber: `+1415${phoneNumberId.slice(-7)}`,
    accessToken: TOKEN,
  })
  if (!saved.ok) throw new Error(saved.error)
  return { phoneNumberId, businessAccountId, id: saved.data.id }
}

describe('Several WhatsApp numbers and Embedded Signup (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('WHATSAPP_APP_SECRET', APP_SECRET)
    vi.stubEnv('WHATSAPP_VERIFY_TOKEN', 'test-verify-token')
    vi.stubEnv('NEXT_PUBLIC_META_APP_ID', APP_ID)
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

  it('keeps one thread per business number and replies from that number', async () => {
    const { domain, user } = await owner()
    const sales = await addNumber(domain.id)
    const support = await addNumber(domain.id)

    const listed = await onListWhatsAppNumbers(domain.id)
    expect(listed.ok && listed.data.map((n) => [n.phoneNumberId, n.isDefault])).toEqual([
      [sales.phoneNumberId, true],
      [support.phoneNumberId, false],
    ])

    const waId = '923001112233'
    await webhook(signed(inbound(sales.phoneNumberId, waId, 'Price of plot 7?')))
    await webhook(signed(inbound(support.phoneNumberId, waId, 'My payment failed')))
    await webhook(signed(inbound(support.phoneNumberId, waId, 'Any update?')))
    const rooms = await client.chatRoom.findMany({
      where: { domainId: domain.id, channel: 'WHATSAPP' },
      include: { channelRef: { select: { externalId: true } }, _count: { select: { messages: true } } },
      orderBy: { createdAt: 'asc' },
    })
    expect(rooms.map((r) => [r.channelRef?.externalId, r._count.messages])).toEqual([
      [sales.phoneNumberId, 1],
      [support.phoneNumberId, 2],
    ])
    // Same contact across both threads.
    expect(new Set(rooms.map((r) => r.customerId)).size).toBe(1)

    const supportRoom = rooms[1]
    await client.chatRoom.update({ where: { id: supportRoom.id }, data: { status: 'LIVE', assignedToUserId: user.id } })
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        return Response.json({ messages: [{ id: 'wamid.reply' }] })
      })
    )
    const res = await agentMessage(
      new Request('http://localhost/api/agent/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ domainId: domain.id, chatRoomId: supportRoom.id, content: 'Checking now' }),
      })
    )
    expect(res.status).toBe(200)
    expect(urls[0]).toContain(`/${support.phoneNumberId}/messages`)
  })

  it('uses the default number for notifications and lets the owner change it', async () => {
    const { domain } = await owner()
    const first = await addNumber(domain.id)
    const second = await addNumber(domain.id)
    expect((await getWhatsAppCredentials(domain.id))?.phoneNumberId).toBe(first.phoneNumberId)

    await onSetDefaultWhatsAppNumber(domain.id, second.id)
    expect((await getWhatsAppCredentials(domain.id))?.phoneNumberId).toBe(second.phoneNumberId)
    expect(await client.whatsAppConfig.count({ where: { domainId: domain.id, isDefault: true } })).toBe(1)

    // A number already connected to another domain cannot be taken over.
    const other = await owner()
    const taken = await onSaveWhatsAppConfig(other.domain.id, {
      phoneNumberId: first.phoneNumberId,
      accessToken: TOKEN,
    })
    expect(taken).toMatchObject({ ok: false, error: 'PHONE_NUMBER_IN_USE' })
  })

  it('refuses a template from another business account than the conversation’s number', async () => {
    const { domain, user } = await owner()
    const sales = await addNumber(domain.id, '700000001')
    await addNumber(domain.id, '700000002')
    await webhook(signed(inbound(sales.phoneNumberId, '923004445566', 'Hello')))
    const room = await client.chatRoom.findFirstOrThrow({ where: { domainId: domain.id, channel: 'WHATSAPP' } })
    await client.chatRoom.update({ where: { id: room.id }, data: { status: 'LIVE', assignedToUserId: user.id } })
    const template = await client.whatsAppTemplate.create({
      data: {
        domainId: domain.id,
        businessAccountId: '700000002',
        metaTemplateId: '1',
        name: 'hello',
        language: 'en',
        category: 'UTILITY',
        status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Hello' }],
      },
    })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const res = await agentMessage(
      new Request('http://localhost/api/agent/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ domainId: domain.id, chatRoomId: room.id, whatsapp: { type: 'template', templateId: template.id } }),
      })
    )
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('TEMPLATE_WRONG_ACCOUNT')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('onboards a number through Embedded Signup and stores only what Meta confirms', async () => {
    const { domain } = await owner()
    const waba = metaId()
    const phone = metaId()
    const calls: Array<{ method: string; url: URL; body?: any }> = []
    let registerFails = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const u = new URL(url)
        calls.push({ method: init.method ?? 'GET', url: u, body: init.body ? JSON.parse(init.body as string) : undefined })
        if (u.pathname.endsWith('/oauth/access_token')) return Response.json({ access_token: 'EAAbusinesstoken', token_type: 'bearer' })
        if (u.pathname.endsWith(`/${waba}/phone_numbers`))
          return Response.json({ data: [{ id: phone, display_phone_number: '+92 300 1234567', verified_name: 'Palm Realty', quality_rating: 'GREEN' }] })
        if (u.pathname.endsWith('/subscribed_apps')) return Response.json({ success: true })
        if (u.pathname.endsWith('/register'))
          return registerFails
            ? Response.json({ error: { code: 133005, message: 'Two step verification PIN Mismatch' } }, { status: 400 })
            : Response.json({ success: true })
        if (u.pathname.endsWith('/message_templates')) return Response.json({ data: [] })
        return Response.json({ error: { message: 'unexpected' } }, { status: 500 })
      })
    )

    // A number the WABA does not list is refused and nothing is stored.
    const mismatch = await onCompleteEmbeddedSignup(domain.id, {
      code: 'AQB-short-lived-code',
      phoneNumberId: metaId(),
      businessAccountId: waba,
    })
    expect(mismatch).toMatchObject({ ok: false, error: 'EMBEDDED_SIGNUP_NUMBER_MISMATCH' })
    expect(await client.whatsAppConfig.count({ where: { domainId: domain.id } })).toBe(0)

    calls.length = 0
    const done = await onCompleteEmbeddedSignup(domain.id, {
      code: 'AQB-short-lived-code',
      phoneNumberId: phone,
      businessAccountId: waba,
      businessId: '5550001',
    })
    expect(done).toMatchObject({ ok: true, data: { registered: true, displayPhoneNumber: '+92 300 1234567', templatesSynced: 0 } })
    const exchange = calls.find((c) => c.url.pathname.endsWith('/oauth/access_token'))!
    expect(exchange.url.searchParams.get('client_id')).toBe(APP_ID)
    expect(exchange.url.searchParams.get('code')).toBe('AQB-short-lived-code')
    expect(calls.find((c) => c.url.pathname.endsWith('/subscribed_apps'))?.method).toBe('POST')
    expect(calls.find((c) => c.url.pathname.endsWith('/register'))?.body).toMatchObject({
      messaging_product: 'whatsapp',
      pin: expect.stringMatching(/^\d{6}$/),
    })

    const config = await client.whatsAppConfig.findUniqueOrThrow({ where: { phoneNumberId: phone }, include: { channel: true } })
    expect(config).toMatchObject({
      domainId: domain.id,
      businessAccountId: waba,
      businessId: '5550001',
      verifiedName: 'Palm Realty',
      onboardedVia: 'EMBEDDED_SIGNUP',
      isActive: true,
      isDefault: true,
    })
    expect(config.accessTokenCiphertext).not.toContain('EAAbusinesstoken')
    expect(config.registrationPinCiphertext).toBeTruthy()
    expect(config.channel).toMatchObject({ type: 'WHATSAPP', externalId: phone, name: 'Palm Realty', isActive: true })

    // A number with an existing two-step PIN is kept inactive until the
    // owner registers it with that PIN.
    registerFails = true
    const phone2 = metaId()
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ access_token: 'EAAbusinesstoken2' }))
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ data: [{ id: phone2, display_phone_number: '+92 300 7654321' }] }))
    const pinned = await onCompleteEmbeddedSignup(domain.id, { code: 'AQB-second-code', phoneNumberId: phone2, businessAccountId: waba })
    expect(pinned).toMatchObject({ ok: true, data: { registered: false, registrationError: 'Two step verification PIN Mismatch' } })
    const stored = await client.whatsAppConfig.findUniqueOrThrow({ where: { phoneNumberId: phone2 } })
    expect(stored).toMatchObject({ isActive: false, isDefault: false, lastError: 'Two step verification PIN Mismatch' })

    registerFails = false
    const retried = await onRetryWhatsAppRegistration(domain.id, stored.id, '123456')
    expect(retried.ok).toBe(true)
    expect(await client.whatsAppConfig.findUniqueOrThrow({ where: { id: stored.id } })).toMatchObject({ isActive: true, lastError: null })
  })
})
