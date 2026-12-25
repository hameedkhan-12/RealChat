import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { resetEnvCacheForTests } from '@/env'
import { runMetaConversions, sha256 } from '@/server/meta-conversions'
import {
  onDisconnectMetaConversions,
  onGetAdResults,
  onGetMetaConversions,
  onSaveCampaignSpend,
  onSaveMetaConversions,
} from '@/actions/ads'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, seedLead, seedProject, cleanup } from './seed'

const TOKEN = 't'.repeat(40)
const DAY = 24 * 60 * 60 * 1000

async function ownerDomain() {
  const domain = await seedDomain({ name: 'Meta Realty' })
  const owner = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as never)
  return domain
}

/** A website (or WhatsApp) lead from a campaign, with the events given. */
async function lead(
  domainId: string,
  opts: {
    phone?: string
    channel?: 'WIDGET' | 'WHATSAPP'
    campaign?: string
    fbclid?: string
    events: Array<{ type: 'LEAD_CAPTURED' | 'SITE_VISIT_SCHEDULED' | 'SITE_VISIT_COMPLETED' | 'LEAD_CONVERTED'; at?: Date }>
  }
) {
  const customer = await seedCustomer({ domainId, name: 'Buyer', phone: opts.phone })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'BOT' })
  await client.chatRoom.update({
    where: { id: room.id },
    data: { channel: opts.channel ?? 'WIDGET', fbclid: opts.fbclid ?? null },
  })
  const l = await seedLead({ domainId, customerId: customer.id, roomId: room.id })
  if (opts.campaign) {
    await client.leadAttribution.create({
      data: { domainId, leadId: l.id, firstTouchAt: new Date(), lastTouchAt: new Date(), lastCampaign: opts.campaign, lastSource: 'facebook' },
    })
  }
  for (const e of opts.events) {
    await client.leadConversionEvent.create({
      data: { domainId, eventType: e.type, dedupeKey: `${e.type}:${l.id}`, occurredAt: e.at ?? new Date(), leadId: l.id, roomId: room.id },
    })
  }
  return { lead: l, customer, room }
}

function meta(response: { status: number; body: unknown }) {
  const calls: Array<{ url: string; data: any[]; testCode: string | null }> = []
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body as URLSearchParams
    calls.push({ url, data: JSON.parse(body.get('data')!), testCode: body.get('test_event_code') })
    return new Response(JSON.stringify(response.body), { status: response.status })
  })
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch }
}

describe('Meta ads feedback (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetEnvCacheForTests()
  })
  afterEach(async () => {
    await cleanup()
  })

  it('stores the token encrypted and never returns it', async () => {
    const domain = await ownerDomain()
    await expect(onSaveMetaConversions(domain.id, { pixelId: '123456789', isActive: true })).resolves.toMatchObject({
      ok: false,
      error: 'META_TOKEN_REQUIRED',
    })
    await expect(
      onSaveMetaConversions(domain.id, { pixelId: '123456789', accessToken: TOKEN, testEventCode: 'TEST123', isActive: true })
    ).resolves.toMatchObject({ ok: true })
    const stored = await client.metaConversionsConfig.findUniqueOrThrow({ where: { domainId: domain.id } })
    expect(stored.accessTokenCiphertext).not.toContain(TOKEN)
    const status = await onGetMetaConversions(domain.id)
    expect(status).toMatchObject({ ok: true, data: { pixelId: '123456789', testEventCode: 'TEST123', isActive: true } })
    expect(JSON.stringify(status)).not.toContain(TOKEN)
    expect(JSON.stringify(status)).not.toContain('accessToken')
    // Updating without a token keeps the saved one.
    await onSaveMetaConversions(domain.id, { pixelId: '987654321', testEventCode: '', isActive: true })
    const after = await client.metaConversionsConfig.findUniqueOrThrow({ where: { domainId: domain.id } })
    expect(after).toMatchObject({ pixelId: '987654321', testEventCode: null, accessTokenCiphertext: stored.accessTokenCiphertext })
  })

  it('sends website leads, visits and sales once, hashed, and skips what Meta cannot use', async () => {
    const domain = await ownerDomain()
    await onSaveMetaConversions(domain.id, { pixelId: '123456789', accessToken: TOKEN, testEventCode: 'TEST123', isActive: true })
    const now = new Date()

    const buyer = await lead(domain.id, {
      phone: '0300-1234567',
      fbclid: 'IwAR-abc',
      events: [{ type: 'LEAD_CAPTURED' }, { type: 'SITE_VISIT_COMPLETED' }, { type: 'LEAD_CONVERTED' }],
    })
    const project = await seedProject({ domainId: domain.id })
    await client.propertyUnit.create({
      data: { domainId: domain.id, projectId: project.id, code: 'B-704', price: BigInt(25_000_000), status: 'SOLD', soldToLeadId: buyer.lead.id, soldAt: now },
    })
    // No way to match: skipped. WhatsApp chat: never queued. Too old: never queued.
    await lead(domain.id, { events: [{ type: 'LEAD_CAPTURED' }] })
    await lead(domain.id, { phone: '03211234567', channel: 'WHATSAPP', events: [{ type: 'LEAD_CAPTURED' }] })
    await lead(domain.id, { phone: '03331234567', events: [{ type: 'LEAD_CAPTURED', at: new Date(now.getTime() - 8 * DAY) }] })

    const { calls, fetchImpl } = meta({ status: 200, body: { events_received: 3 } })
    const result = await runMetaConversions({ now, fetchImpl })
    expect(result).toMatchObject({ queued: 4, sent: 3, skipped: 1, failed: 0 })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain('/123456789/events')
    expect(calls[0].testCode).toBe('TEST123')
    const byName = Object.fromEntries(calls[0].data.map((e) => [e.event_name, e]))
    expect(Object.keys(byName).sort()).toEqual(['Lead', 'Purchase', 'SiteVisit'])
    expect(byName.Lead).toMatchObject({ action_source: 'chat', user_data: { ph: [sha256('923001234567')] } })
    expect(byName.Lead.user_data.fbc).toMatch(/^fb\.1\.\d+\.IwAR-abc$/)
    expect(byName.SiteVisit.action_source).toBe('physical_store')
    expect(byName.Purchase.custom_data).toEqual({ currency: 'PKR', value: 25_000_000 })
    expect(JSON.stringify(calls[0].data)).not.toContain('3001234567')

    const deliveries = await client.metaConversionDelivery.findMany({ where: { domainId: domain.id } })
    expect(deliveries.map((d) => d.status).sort()).toEqual(['SENT', 'SENT', 'SENT', 'SKIPPED'])
    expect((await client.metaConversionsConfig.findUniqueOrThrow({ where: { domainId: domain.id } })).lastSentAt).toEqual(now)

    // A second run sends nothing new.
    const again = meta({ status: 200, body: { events_received: 0 } })
    await expect(runMetaConversions({ now, fetchImpl: again.fetchImpl })).resolves.toMatchObject({ queued: 0, sent: 0 })
    expect(again.calls).toHaveLength(0)
  })

  it('keeps events queued after a bad token and waits before trying again', async () => {
    const domain = await ownerDomain()
    await onSaveMetaConversions(domain.id, { pixelId: '123456789', accessToken: TOKEN, isActive: true })
    await lead(domain.id, { phone: '03001234567', events: [{ type: 'SITE_VISIT_SCHEDULED' }] })
    const now = new Date()

    const bad = meta({ status: 400, body: { error: { message: 'Invalid OAuth access token', code: 190 } } })
    await expect(runMetaConversions({ now, fetchImpl: bad.fetchImpl })).resolves.toMatchObject({ sent: 0, failed: 0 })
    const config = await client.metaConversionsConfig.findUniqueOrThrow({ where: { domainId: domain.id } })
    expect(config.lastError).toBe('Invalid OAuth access token')
    expect(await client.metaConversionDelivery.findFirstOrThrow({ where: { domainId: domain.id } })).toMatchObject({ status: 'PENDING', attempts: 1 })

    // A minute later: no call. After the owner pastes a new token: sent.
    const soon = meta({ status: 200, body: { events_received: 1 } })
    await runMetaConversions({ now: new Date(now.getTime() + 60_000), fetchImpl: soon.fetchImpl })
    expect(soon.calls).toHaveLength(0)
    await onSaveMetaConversions(domain.id, { pixelId: '123456789', accessToken: 'n'.repeat(40), isActive: true })
    await expect(runMetaConversions({ now: new Date(now.getTime() + 120_000), fetchImpl: soon.fetchImpl })).resolves.toMatchObject({ sent: 1 })
    expect(soon.calls[0].data[0].event_name).toBe('Schedule')
  })

  it('stops and drops the token on disconnect', async () => {
    const domain = await ownerDomain()
    await onSaveMetaConversions(domain.id, { pixelId: '123456789', accessToken: TOKEN, isActive: true })
    await lead(domain.id, { phone: '03001234567', events: [{ type: 'LEAD_CAPTURED' }] })
    await expect(onDisconnectMetaConversions(domain.id)).resolves.toMatchObject({ ok: true })
    expect(await client.metaConversionsConfig.count({ where: { domainId: domain.id } })).toBe(0)
    const { calls, fetchImpl } = meta({ status: 200, body: {} })
    await expect(runMetaConversions({ fetchImpl })).resolves.toMatchObject({ queued: 0, sent: 0 })
    expect(calls).toHaveLength(0)
  })

  it('shows each campaign with spend and what a visit cost, to owners only', async () => {
    const domain = await ownerDomain()
    await lead(domain.id, { campaign: 'DHA launch', events: [{ type: 'LEAD_CAPTURED' }, { type: 'SITE_VISIT_SCHEDULED' }, { type: 'SITE_VISIT_COMPLETED' }] })
    await lead(domain.id, { campaign: 'DHA launch', events: [{ type: 'LEAD_CAPTURED' }, { type: 'SITE_VISIT_SCHEDULED' }] })
    await lead(domain.id, { campaign: 'Bahria plots', events: [{ type: 'LEAD_CAPTURED' }] })
    await lead(domain.id, { events: [{ type: 'LEAD_CAPTURED' }] })

    await expect(onSaveCampaignSpend(domain.id, 'DHA launch', 150_000)).resolves.toMatchObject({ ok: true })
    await onSaveCampaignSpend(domain.id, 'Gulberg (no leads yet)', 40_000)
    const res = await onGetAdResults(domain.id)
    expect(res.ok && res.data).toEqual([
      { campaign: 'DHA launch', leads: 2, visitsBooked: 2, visitsDone: 1, sales: 0, spend: 150_000 },
      { campaign: 'Bahria plots', leads: 1, visitsBooked: 0, visitsDone: 0, sales: 0, spend: null },
      { campaign: 'Gulberg (no leads yet)', leads: 0, visitsBooked: 0, visitsDone: 0, sales: 0, spend: 40_000 },
    ])
    // 0 clears it.
    await onSaveCampaignSpend(domain.id, 'Gulberg (no leads yet)', 0)
    expect(await client.campaignSpend.count({ where: { domainId: domain.id } })).toBe(1)

    const agent = await seedUser({ email: `${uid()}@example.com` })
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    vi.mocked(currentUser).mockResolvedValue({ id: agent.clerkId } as never)
    await expect(onGetAdResults(domain.id)).resolves.toMatchObject({ ok: false })
    await expect(onSaveCampaignSpend(domain.id, 'DHA launch', 1)).resolves.toMatchObject({ ok: false })
  })
})
