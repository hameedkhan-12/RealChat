import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import {
  onAddQuietLeads,
  onCreateReactivationCampaign,
  onGetReactivationCampaign,
  onImportOldLeads,
  onStartReactivation,
  onUpdateReactivationSettings,
} from '@/actions/reactivation'
import { handleReactivationReply, reactivationContext, runReactivation, STOP_CONFIRMATION } from '@/server/reactivation'
import { processWhatsAppWebhook } from '@/server/communications/whatsapp/inbound'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, seedLead, cleanup } from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

const { sendAgentWhatsAppReply } = vi.hoisted(() => ({ sendAgentWhatsAppReply: vi.fn() }))
vi.mock('@/server/communications/whatsapp/whatsapp.service', async (orig) => ({
  ...(await orig<typeof import('@/server/communications/whatsapp/whatsapp.service')>()),
  sendAgentWhatsAppReply,
}))

/** 12:00 in Karachi on a fixed day: inside sending hours. */
const NOON_PKT = new Date('2026-12-15T07:00:00Z')

async function setup(options: { whatsapp?: boolean } = {}) {
  const domain = await seedDomain({ name: 'Skyline Realty' })
  await client.domain.update({ where: { id: domain.id }, data: { timezone: 'Asia/Karachi' } })
  const owner = await seedUser({ email: 'owner@example.com' })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as any)
  await client.realEstateProject.create({ data: { domainId: domain.id, name: 'Skyline Heights', slug: `sh-${uid().slice(0, 8)}` } })
  let templateId: string | null = null
  if (options.whatsapp !== false) {
    await client.whatsAppConfig.create({
      data: { domainId: domain.id, phoneNumberId: `pn-${uid().slice(0, 12)}`, accessTokenCiphertext: 'x', isActive: true, businessAccountId: 'waba' },
    })
    templateId = (
      await client.whatsAppTemplate.create({
        data: {
          domainId: domain.id,
          businessAccountId: 'waba',
          metaTemplateId: uid(),
          name: 'lead_reactivation',
          language: 'en',
          category: 'MARKETING',
          status: 'APPROVED',
          components: [{ type: 'BODY', text: 'Assalam o Alaikum {{1}}, this is {{2}}. Are you still looking at {{3}}? Reply STOP to opt out.' }],
        },
      })
    ).id
  }
  const created = await onCreateReactivationCampaign(domain.id, 'Old DHA leads')
  if (!created.ok) throw new Error(created.error)
  return { domain, owner, campaignId: created.data.id, templateId }
}

const CSV = [
  'Name,Phone,Email,Project,Notes,Last Contacted',
  'Ali Raza,0300 1234567,,Skyline Heights,Wants 2 bed,15/03/2024',
  'Sana Khan,+92 321 7654321,sana@example.com,,,',
  'Ali again,03001234567,,,,', // duplicate number
  'No Phone,,,,,',
].join('\n')

describe('bringing old leads back (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sendAgentWhatsAppReply.mockResolvedValue({ accepted: true, providerMessageId: 'wamid.1' })
  })
  afterEach(async () => {
    await cleanup()
  })

  it('imports a CSV into leads with closed WhatsApp threads, matching people already here', async () => {
    const { domain, campaignId } = await setup()
    const existing = await seedCustomer({ domainId: domain.id, name: 'Sana K', phone: '0321-7654321' })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: existing.id, status: 'CLOSED' })
    const existingLead = await seedLead({ domainId: domain.id, customerId: existing.id, roomId: room.id })

    const res = await onImportOldLeads(campaignId, CSV)
    expect(res.ok && res.data).toMatchObject({ total: 4, created: 1, existing: 1, duplicates: 1, errors: [{ row: 5 }] })

    const ali = await client.customer.findFirstOrThrow({ where: { domainId: domain.id, phone: '+923001234567' }, include: { chatRooms: true, leads: true } })
    expect(ali.chatRooms[0]).toMatchObject({ channel: 'WHATSAPP', status: 'CLOSED', externalThreadId: '923001234567' })
    expect(ali.chatRooms[0]!.lastActivityAt.toISOString()).toBe('2024-03-15T00:00:00.000Z')
    expect(ali.leads[0]).toMatchObject({ status: 'CONTACTED' })
    expect(ali.leads[0]!.projectId).not.toBeNull()
    const targets = await client.reactivationTarget.findMany({ where: { campaignId } })
    expect(targets.map((t) => t.leadId).sort()).toEqual([ali.leads[0]!.id, existingLead.id].sort())
    // Importing is not a new enquiry: no lead alerts were queued.
    expect(await client.communicationDelivery.count({ where: { domainId: domain.id } })).toBe(0)
  })

  it('lists what is missing before it can start', async () => {
    const { campaignId } = await setup({ whatsapp: false })
    const detail = await onGetReactivationCampaign(campaignId)
    expect(detail.ok && detail.data.problems).toEqual([
      'Connect a WhatsApp number under Website settings → WhatsApp.',
      'Pick an approved WhatsApp template.',
      'Add leads first: import a file or add quiet leads.',
    ])
    expect(await onStartReactivation(campaignId)).toMatchObject({ ok: false, error: 'CAMPAIGN_NOT_READY' })
  })

  it('sends the template in office hours within the daily limit, and skips who it should', async () => {
    const { domain, campaignId, templateId } = await setup()
    await onImportOldLeads(campaignId, CSV)
    // Someone who asked us to stop before, and a lead that went quiet here.
    const out = await seedCustomer({ domainId: domain.id, name: 'Opted Out', phone: '03331112222' })
    await client.customer.update({ where: { id: out.id }, data: { optedOutAt: new Date() } })
    const outRoom = await seedRoom({ id: uid(), domainId: domain.id, customerId: out.id, status: 'CLOSED', lastActivityAt: new Date('2024-01-01') })
    await seedLead({ domainId: domain.id, customerId: out.id, roomId: outRoom.id })
    const quiet = await seedCustomer({ domainId: domain.id, name: 'Quiet Lead', phone: '03451231234' })
    const quietRoom = await seedRoom({ id: uid(), domainId: domain.id, customerId: quiet.id, status: 'CLOSED', lastActivityAt: new Date('2024-01-01') })
    await seedLead({ domainId: domain.id, customerId: quiet.id, roomId: quietRoom.id })

    // Quiet leads exclude people who opted out; an import of their number still adds them (and the send skips them).
    expect(await onAddQuietLeads(campaignId, 90)).toMatchObject({ ok: true, data: { added: 1 } })
    expect(await onImportOldLeads(campaignId, 'phone\n0333 1112222\n')).toMatchObject({ ok: true, data: { existing: 1 } })

    expect((await onUpdateReactivationSettings(campaignId, { templateId, variables: { '1': 'first_name', '2': 'company', '3': 'project' }, dailyLimit: 2 })).ok).toBe(true)
    expect((await onStartReactivation(campaignId)).ok).toBe(true)

    // Night in Karachi: nothing goes out.
    expect((await runReactivation({ now: new Date('2026-12-15T20:00:00Z') })).sent).toBe(0)

    const first = await runReactivation({ now: NOON_PKT })
    expect(first.sent).toBe(2)
    const call = sendAgentWhatsAppReply.mock.calls[0]![0]
    expect(call.content).toBe('Assalam o Alaikum Ali, this is Skyline Realty. Are you still looking at Skyline Heights? Reply STOP to opt out.')
    expect(call.outbound.template).toMatchObject({ name: 'lead_reactivation', languageCode: 'en' })
    const msg = await client.chatMessage.findUniqueOrThrow({ where: { id: call.messageId } })
    expect(msg).toMatchObject({ senderType: 'BOT', kind: 'template' })

    // Daily limit reached for today.
    expect((await runReactivation({ now: new Date(NOON_PKT.getTime() + 60_000) })).sent).toBe(0)
    // Next day: the quiet lead is sent, the opted-out person skipped, and the campaign finishes.
    const next = await runReactivation({ now: new Date(NOON_PKT.getTime() + 86_400_000) })
    expect(next).toMatchObject({ sent: 1, skipped: 1 })
    const skipped = await client.reactivationTarget.findFirstOrThrow({ where: { campaignId, status: 'SKIPPED' } })
    expect(skipped.reason).toBe('OPTED_OUT')
    expect((await client.reactivationCampaign.findUniqueOrThrow({ where: { id: campaignId } })).status).toBe('COMPLETED')
    expect(sendAgentWhatsAppReply).toHaveBeenCalledTimes(3)
  })

  it('records a send failure without retrying it', async () => {
    const { campaignId, templateId } = await setup()
    await onImportOldLeads(campaignId, 'phone\n03001234567\n')
    await onUpdateReactivationSettings(campaignId, { templateId, variables: {}, dailyLimit: 10 })
    await onStartReactivation(campaignId)
    sendAgentWhatsAppReply.mockResolvedValue({ accepted: false, error: '131026' })
    expect((await runReactivation({ now: NOON_PKT })).failed).toBe(1)
    const t = await client.reactivationTarget.findFirstOrThrow({ where: { campaignId } })
    expect(t).toMatchObject({ status: 'FAILED', reason: 'SEND_FAILED:131026' })
  })

  it('a reply reopens the thread; STOP opts the person out for good', async () => {
    const { domain, campaignId, templateId } = await setup()
    await onImportOldLeads(campaignId, 'name,phone\nAli Raza,03001234567\nSana Khan,03217654321\n')
    await onUpdateReactivationSettings(campaignId, { templateId, variables: {}, dailyLimit: 10 })
    await onStartReactivation(campaignId)
    await runReactivation({ now: NOON_PKT })
    const rooms = await client.chatRoom.findMany({ where: { domainId: domain.id, channel: 'WHATSAPP' }, include: { customer: true } })
    const ali = rooms.find((r) => r.customer.name === 'Ali Raza')!
    const sana = rooms.find((r) => r.customer.name === 'Sana Khan')!

    const yes = await handleReactivationReply({ domainId: domain.id, roomId: ali.id, text: 'Ji haan, still looking for 2 bed' })
    expect(yes).toEqual({ matched: true, optedOut: false, status: 'WAITING_AGENT' })
    expect((await client.chatRoom.findUniqueOrThrow({ where: { id: ali.id } })).status).toBe('WAITING_AGENT')
    expect(await reactivationContext(domain.id, ali.id, new Date(NOON_PKT.getTime() + 3_600_000))).toContain('still looking')

    const stop = await handleReactivationReply({ domainId: domain.id, roomId: sana.id, text: 'STOP' })
    expect(stop).toMatchObject({ matched: true, optedOut: true })
    expect((await client.customer.findUniqueOrThrow({ where: { id: sana.customerId } })).optedOutAt).not.toBeNull()
    const statuses = (await client.reactivationTarget.findMany({ where: { campaignId }, include: { lead: true } }))
      .map((t) => [t.lead.customerId === ali.customerId ? 'ali' : 'sana', t.status])
      .sort()
    expect(statuses).toEqual([['ali', 'REPLIED'], ['sana', 'OPTED_OUT']])

    // Someone who was never re-contacted is not touched.
    const other = await seedCustomer({ domainId: domain.id, phone: '03009999999' })
    const otherRoom = await seedRoom({ id: uid(), domainId: domain.id, customerId: other.id, status: 'CLOSED' })
    expect(await handleReactivationReply({ domainId: domain.id, roomId: otherRoom.id, text: 'stop' })).toEqual({ matched: false })
  })

  it('is for owners only, and not across websites', async () => {
    const { domain, campaignId } = await setup()
    const agent = await seedUser()
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    vi.mocked(currentUser).mockResolvedValue({ id: agent.clerkId } as any)
    expect(await onImportOldLeads(campaignId, CSV)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
    const stranger = await seedUser()
    const otherSite = await seedDomain()
    await seedDomainMember({ domainId: otherSite.id, userId: stranger.id, role: 'OWNER' })
    vi.mocked(currentUser).mockResolvedValue({ id: stranger.clerkId } as any)
    expect(await onGetReactivationCampaign(campaignId)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
  })

  it('handles a real inbound STOP: thread gets the confirmation, nothing else answers', async () => {
    const { domain, campaignId, templateId } = await setup()
    await onImportOldLeads(campaignId, 'name,phone\nAli Raza,03001234567\n')
    await onUpdateReactivationSettings(campaignId, { templateId, variables: {}, dailyLimit: 10 })
    await onStartReactivation(campaignId)
    await runReactivation({ now: NOON_PKT })
    const config = await client.whatsAppConfig.findFirstOrThrow({ where: { domainId: domain.id } })

    const result = await processWhatsAppWebhook({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        metadata: { phone_number_id: config.phoneNumberId },
        contacts: [{ wa_id: '923001234567', profile: { name: 'Ali' } }],
        messages: [{ id: `wamid.${uid()}`, from: '923001234567', type: 'text', text: { body: 'Band karo' } }],
      } }] }],
    } as any)
    expect(result.agentRoomIds).toEqual([])

    const room = await client.chatRoom.findFirstOrThrow({ where: { domainId: domain.id, externalThreadId: '923001234567' } })
    expect(room.status).toBe('CLOSED')
    const messages = await client.chatMessage.findMany({ where: { chatRoomId: room.id }, orderBy: { createdAt: 'asc' } })
    expect(messages.map((m) => m.senderType)).toEqual(['BOT', 'VISITOR', 'BOT'])
    expect(messages[2]!.message).toBe(STOP_CONFIRMATION)
    expect((await client.reactivationTarget.findFirstOrThrow({ where: { campaignId } })).status).toBe('OPTED_OUT')
  })
})
