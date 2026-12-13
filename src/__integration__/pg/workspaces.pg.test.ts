import { afterEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { onIntegrateDomain } from '@/actions/settings'
import { onSaveWhatsAppConfig, onDisableWhatsApp } from '@/actions/communications'
import { POST } from '@/app/api/webhooks/whatsapp/route'
import { ensureOwnerWorkspace, syncWorkspaceMember } from '@/server/workspaces'
import { uid, seedDomain, seedUser, seedDomainMember, cleanup } from './seed'

const APP_SECRET = 'test-app-secret'

function setClerk(clerkId: string) {
  vi.mocked(currentUser).mockResolvedValue({ id: clerkId } as any)
}

const workspaceIds: string[] = []

afterEach(async () => {
  await cleanup()
  // Workspaces created by the code under test (not the seed helpers).
  if (workspaceIds.length) {
    await client.workspace.deleteMany({ where: { id: { in: workspaceIds.splice(0) } } })
  }
})

describe('workspaces and channels', () => {
  it('creates one workspace per owner and a WIDGET channel per domain', async () => {
    const user = await seedUser({ fullname: 'Ayesha' })
    setClerk(user.clerkId)

    const first = await onIntegrateDomain(`a-${uid()}.com`, 'icon')
    const second = await onIntegrateDomain(`b-${uid()}.com`, 'icon')
    expect(first.ok && second.ok).toBe(true)

    const domains = await client.domain.findMany({
      where: { members: { some: { userId: user.id } } },
      select: { id: true, publicKey: true, workspaceId: true, channels: true },
    })
    expect(domains).toHaveLength(2)
    expect(new Set(domains.map((d) => d.workspaceId)).size).toBe(1)
    workspaceIds.push(domains[0].workspaceId)

    for (const d of domains) {
      expect(d.channels).toHaveLength(1)
      expect(d.channels[0]).toMatchObject({ type: 'WIDGET', externalId: d.publicKey, workspaceId: d.workspaceId })
    }
    const member = await client.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: domains[0].workspaceId, userId: user.id } },
    })
    expect(member.role).toBe('OWNER')
    await client.domain.deleteMany({ where: { id: { in: domains.map((d) => d.id) } } })
  })

  it('reuses the oldest owned workspace and never downgrades a member', async () => {
    const owner = await seedUser()
    const domain = await seedDomain()
    const ws = (await client.domain.findUniqueOrThrow({ where: { id: domain.id } })).workspaceId

    await client.$transaction((tx) => syncWorkspaceMember(tx, { domainId: domain.id, userId: owner.id, role: 'OWNER' }))
    expect(await client.$transaction((tx) => ensureOwnerWorkspace(tx, owner))).toBe(ws)

    await client.$transaction((tx) => syncWorkspaceMember(tx, { domainId: domain.id, userId: owner.id, role: 'AGENT' }))
    const member = await client.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: ws, userId: owner.id } },
    })
    expect(member.role).toBe('OWNER')
  })

  it('keeps the WHATSAPP channel in step with the config and links inbound rooms and identities', async () => {
    vi.stubEnv('WHATSAPP_APP_SECRET', APP_SECRET)
    vi.stubEnv('WHATSAPP_VERIFY_TOKEN', 'verify')
    const domain = await seedDomain()
    const owner = await seedUser()
    await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
    setClerk(owner.clerkId)
    const phoneNumberId = String(Date.now())

    const saved = await onSaveWhatsAppConfig(domain.id, {
      phoneNumberId,
      businessAccountId: '987654321',
      displayPhoneNumber: '+14155550100',
      accessToken: 'EAAGk2longlivedtesttoken123456',
    })
    expect(saved.ok).toBe(true)
    const channel = await client.channel.findUniqueOrThrow({
      where: { domainId_type: { domainId: domain.id, type: 'WHATSAPP' } },
    })
    expect(channel).toMatchObject({ externalId: phoneNumberId, isActive: true, name: '+14155550100' })

    const waId = '923001234567'
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: phoneNumberId },
        contacts: [{ wa_id: waId, profile: { name: 'Bilal' } }],
        messages: [{ id: `wamid.${uid()}`, from: waId, type: 'text', text: { body: 'Hi' } }],
      } }] }],
    })
    const sig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex')}`
    const res = await POST(new Request('http://localhost/api/webhooks/whatsapp', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body,
    }))
    expect(res.status).toBe(200)

    const room = await client.chatRoom.findFirstOrThrow({ where: { domainId: domain.id, channel: 'WHATSAPP' } })
    expect(room.channelId).toBe(channel.id)
    const identity = await client.contactIdentity.findUniqueOrThrow({
      where: { domainId_kind_externalId: { domainId: domain.id, kind: 'WA_ID', externalId: waId } },
    })
    expect(identity.customerId).toBe(room.customerId)

    await onDisableWhatsApp(domain.id)
    expect((await client.channel.findUniqueOrThrow({ where: { id: channel.id } })).isActive).toBe(false)
  })
})

describe('WhatsApp business-scoped user ids', () => {
  const BSUID = 'PK.48291037465512093871'

  async function setup() {
    vi.stubEnv('WHATSAPP_APP_SECRET', APP_SECRET)
    vi.stubEnv('WHATSAPP_VERIFY_TOKEN', 'verify')
    const domain = await seedDomain()
    const owner = await seedUser()
    await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
    setClerk(owner.clerkId)
    const phoneNumberId = `${Date.now()}${Math.floor(Math.random() * 1000)}`
    await onSaveWhatsAppConfig(domain.id, {
      phoneNumberId,
      businessAccountId: '987654321',
      displayPhoneNumber: '+14155550100',
      accessToken: 'EAAGk2longlivedtesttoken123456',
    })
    return { domain, phoneNumberId }
  }

  async function deliver(phoneNumberId: string, value: Record<string, unknown>) {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: phoneNumberId }, ...value } }] }],
    })
    const sig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex')}`
    const res = await POST(new Request('http://localhost/api/webhooks/whatsapp', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body,
    }))
    return res.json()
  }

  const text = (extra: Record<string, unknown>) => ({ id: `wamid.${uid()}`, type: 'text', text: { body: 'Salam' }, ...extra })

  it('routes a username user with no phone into one BSUID-keyed thread', async () => {
    const { domain, phoneNumberId } = await setup()
    const contacts = [{ user_id: BSUID, profile: { username: 'sana.homes' } }]
    await deliver(phoneNumberId, { contacts, messages: [text({ from_user_id: BSUID })] })
    await deliver(phoneNumberId, { contacts, messages: [text({ from_user_id: BSUID })] })

    const rooms = await client.chatRoom.findMany({ where: { domainId: domain.id, channel: 'WHATSAPP' } })
    expect(rooms).toHaveLength(1)
    expect(rooms[0].externalThreadId).toBe(BSUID)
    const customer = await client.customer.findUniqueOrThrow({ where: { id: rooms[0].customerId } })
    expect(customer).toMatchObject({ phone: null, name: 'sana.homes' })
    expect(await client.chatMessage.count({ where: { chatRoomId: rooms[0].id } })).toBe(2)
  })

  it('links a BSUID to an existing phone thread and keeps routing there without the phone', async () => {
    const { domain, phoneNumberId } = await setup()
    const waId = '923331112222'
    await deliver(phoneNumberId, { contacts: [{ wa_id: waId }], messages: [text({ from: waId })] })
    await deliver(phoneNumberId, {
      contacts: [{ wa_id: waId, user_id: BSUID }],
      messages: [text({ from: waId, from_user_id: BSUID })],
    })
    await deliver(phoneNumberId, { contacts: [{ user_id: BSUID }], messages: [text({ from_user_id: BSUID })] })

    // The third message has no phone: the stored BSUID finds the contact, and
    // the contact's existing phone-keyed thread continues.
    const rooms = await client.chatRoom.findMany({ where: { domainId: domain.id, channel: 'WHATSAPP' } })
    expect(rooms).toHaveLength(1)
    expect(rooms[0].externalThreadId).toBe(waId)
    expect(await client.chatMessage.count({ where: { chatRoomId: rooms[0].id } })).toBe(3)
    const ids = await client.contactIdentity.findMany({ where: { domainId: domain.id } })
    expect(ids.map((i) => i.kind).sort()).toEqual(['WA_BSUID', 'WA_ID'])
    expect(ids.every((i) => i.customerId === rooms[0].customerId)).toBe(true)
  })

  it('moves the identity and thread when Meta reissues the BSUID', async () => {
    const { domain, phoneNumberId } = await setup()
    const next = 'PK.99887766554433221100'
    await deliver(phoneNumberId, { contacts: [{ user_id: BSUID }], messages: [text({ from_user_id: BSUID })] })
    const result = await deliver(phoneNumberId, {
      messages: [{ id: `wamid.${uid()}`, type: 'system', system: { type: 'user_changed_user_id', user_id: next, previous_user_id: BSUID } }],
    })
    expect(result.identityChanges).toBe(1)
    await deliver(phoneNumberId, { contacts: [{ user_id: next }], messages: [text({ from_user_id: next })] })

    const rooms = await client.chatRoom.findMany({ where: { domainId: domain.id, channel: 'WHATSAPP' } })
    expect(rooms).toHaveLength(1)
    expect(rooms[0].externalThreadId).toBe(next)
    expect(await client.chatMessage.count({ where: { chatRoomId: rooms[0].id } })).toBe(2)
  })
})
