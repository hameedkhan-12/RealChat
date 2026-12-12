import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { hashToken } from '@/lib/session'
import { POST as createSession } from '@/app/api/widget/session/route'
import { POST as touch } from '@/app/api/widget/touch/route'
import { ensureLeadForRoomStandalone, changeLeadStatus } from '@/server/leads'
import { onGetAnalytics } from '@/actions/analytics'
import {
  uid,
  seedDomain,
  seedUser,
  seedDomainMember,
  seedCustomer,
  seedRoom,
  seedProject,
  seedLead,
  seedVisitorSession,
  cleanup,
} from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

function setClerk(clerkId: string | null) {
  vi.mocked(currentUser).mockResolvedValue(clerkId ? ({ id: clerkId } as any) : null)
}

async function ownerOf(domainName = 'Attribution Domain') {
  const domain = await seedDomain({ name: domainName })
  const user = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId: domain.id, userId: user.id, role: 'OWNER' })
  return { domain, user }
}

async function agentOf(domainId: string) {
  const user = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId, userId: user.id, role: 'AGENT' })
  return user
}

function sessionRequest(publicKey: string, body: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/widget/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: publicKey, ...body }),
  })
}

function touchRequest(token: string, body: Record<string, unknown>) {
  return new Request('http://localhost/api/widget/touch', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify(body),
  })
}

describe('lead attribution and analytics (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('TURNSTILE_SECRET_KEY', '')
    setClerk(null)
  })

  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('captures normalized first touch and a conversation event on session creation', async () => {
    const domain = await seedDomain({ publicKey: uid().replace(/-/g, '') })
    const res = await createSession(
      sessionRequest(domain.publicKey, {
        pageUrl: 'https://example.com/pricing?x=1',
        utm: { utm_source: 'Google Ads', utm_medium: 'CPC', utm_campaign: 'Spring' },
        referrer: 'https://www.google.com/search?q=flats',
        gclid: 'abc_123',
      })
    )
    expect(res.status).toBe(200)
    const json = await res.json()

    const room = await client.chatRoom.findUnique({ where: { id: json.chatRoomId } })
    expect(room?.landingPath).toBe('/pricing')
    expect(room?.referrer).toBe('google.com')
    expect(room?.gclid).toBe('abc_123')
    // Raw capture is preserved for compatibility.
    expect(room?.utm).toEqual({
      utm_source: 'Google Ads',
      utm_medium: 'CPC',
      utm_campaign: 'Spring',
    })

    const events = await client.leadConversionEvent.findMany({
      where: { domainId: domain.id, roomId: json.chatRoomId },
    })
    expect(events).toHaveLength(1)
    expect(events[0].eventType).toBe('CONVERSATION_STARTED')
    expect(events[0].dedupeKey).toBe(`room_started:${json.chatRoomId}`)
  })

  it('advances last touch on a restored session but never erases it with a direct visit', async () => {
    const { domain } = await ownerOf()
    const customer = await seedCustomer({ domainId: domain.id })
    const token = `tok-${uid()}`
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'BOT',
    })
    await seedVisitorSession(token, room.id)
    await client.chatRoom.update({
      where: { id: room.id },
      data: {
        pageUrl: 'https://example.com/pricing',
        utm: { utm_source: 'google', utm_campaign: 'spring' },
        landingPath: '/pricing',
      },
    })
    const lead = await seedLead({ domainId: domain.id, customerId: customer.id, roomId: room.id })
    await client.leadAttribution.create({
      data: {
        domainId: domain.id,
        leadId: lead.id,
        firstSource: 'google',
        firstCampaign: 'spring',
        firstLandingPath: '/pricing',
        firstTouchAt: new Date(),
        lastSource: 'google',
        lastCampaign: 'spring',
        lastLandingPath: '/pricing',
        lastTouchAt: new Date(),
      },
    })

    // Direct revisit: no acquisition data, so it must be a no-op.
    const direct = await touch(touchRequest(token, { pageUrl: 'https://example.com/' }))
    expect(direct.status).toBe(200)
    expect((await direct.json()).updated).toBe(false)
    expect((await client.chatRoom.findUnique({ where: { id: room.id } }))?.lastTouch).toBeNull()

    // Campaign revisit: last touch advances, first touch is untouched.
    const campaign = await touch(
      touchRequest(token, {
        pageUrl: 'https://example.com/landing',
        utm: { utm_source: 'facebook', utm_campaign: 'retargeting' },
      })
    )
    expect(campaign.status).toBe(200)
    expect((await campaign.json()).updated).toBe(true)

    const storedRoom = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(storedRoom?.utm).toEqual({ utm_source: 'google', utm_campaign: 'spring' })
    expect((storedRoom?.lastTouch as any).source).toBe('facebook')
    expect((storedRoom?.lastTouch as any).campaign).toBe('retargeting')

    const attribution = await client.leadAttribution.findUnique({ where: { leadId: lead.id } })
    expect(attribution?.firstSource).toBe('google')
    expect(attribution?.firstCampaign).toBe('spring')
    expect(attribution?.lastSource).toBe('facebook')
    expect(attribution?.lastCampaign).toBe('retargeting')
    expect(attribution?.lastLandingPath).toBe('/landing')

    // A later direct visit still cannot overwrite the known campaign.
    const directAgain = await touch(touchRequest(token, { pageUrl: 'https://example.com/' }))
    expect((await directAgain.json()).updated).toBe(false)
    expect(
      ((await client.chatRoom.findUnique({ where: { id: room.id } }))?.lastTouch as any).campaign
    ).toBe('retargeting')
  })

  it('creates a lead attribution snapshot and LEAD_CAPTURED once, without overwriting first touch', async () => {
    const { domain } = await ownerOf()
    const customer = await seedCustomer({ domainId: domain.id, email: 'lead@example.com' })
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'BOT',
    })
    await client.chatRoom.update({
      where: { id: room.id },
      data: {
        pageUrl: 'https://example.com/blog/post',
        utm: { utm_source: 'google', utm_campaign: 'first-campaign' },
        referrer: 'google.com',
        landingPath: '/blog/post',
      },
    })

    const lead = await ensureLeadForRoomStandalone(room.id)
    expect(lead).toBeTruthy()

    let attribution = await client.leadAttribution.findUnique({ where: { leadId: lead!.id } })
    expect(attribution?.firstSource).toBe('google')
    expect(attribution?.firstCampaign).toBe('first-campaign')
    expect(attribution?.firstLandingPath).toBe('/blog/post')
    expect(attribution?.lastSource).toBe('google')

    // Later room changes must not rewrite the lead's first touch.
    await client.chatRoom.update({
      where: { id: room.id },
      data: { utm: { utm_source: 'facebook', utm_campaign: 'second-campaign' } },
    })
    await ensureLeadForRoomStandalone(room.id)

    attribution = await client.leadAttribution.findUnique({ where: { leadId: lead!.id } })
    expect(attribution?.firstSource).toBe('google')
    expect(attribution?.firstCampaign).toBe('first-campaign')

    const events = await client.leadConversionEvent.count({
      where: { domainId: domain.id, leadId: lead!.id, eventType: 'LEAD_CAPTURED' },
    })
    expect(events).toBe(1)
  })

  it('emits one deduplicated event per real stage transition', async () => {
    const { domain, user } = await ownerOf()
    const customer = await seedCustomer({ domainId: domain.id, email: 'stage@example.com' })
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'BOT',
    })
    const lead = await seedLead({ domainId: domain.id, customerId: customer.id, roomId: room.id })

    const qualify = () =>
      changeLeadStatus({
        leadId: lead.id,
        domainId: domain.id,
        actorUserId: user.id,
        role: 'OWNER',
        status: 'QUALIFIED',
      })

    await qualify()
    // Repeating the current status is a no-op and must not emit a second event.
    await qualify()
    await changeLeadStatus({
      leadId: lead.id,
      domainId: domain.id,
      actorUserId: user.id,
      role: 'OWNER',
      status: 'SITE_VISIT_SCHEDULED',
    })
    await changeLeadStatus({
      leadId: lead.id,
      domainId: domain.id,
      actorUserId: user.id,
      role: 'OWNER',
      status: 'SITE_VISIT_COMPLETED',
    })
    await changeLeadStatus({
      leadId: lead.id,
      domainId: domain.id,
      actorUserId: user.id,
      role: 'OWNER',
      status: 'NEGOTIATION',
    })
    await changeLeadStatus({
      leadId: lead.id,
      domainId: domain.id,
      actorUserId: user.id,
      role: 'OWNER',
      status: 'CONVERTED',
    })

    const events = await client.leadConversionEvent.groupBy({
      by: ['eventType'],
      where: { domainId: domain.id, leadId: lead.id },
      _count: { _all: true },
    })
    const counts = Object.fromEntries(events.map((e) => [e.eventType, e._count._all]))
    expect(counts.LEAD_QUALIFIED).toBe(1)
    expect(counts.SITE_VISIT_SCHEDULED).toBe(1)
    expect(counts.SITE_VISIT_COMPLETED).toBe(1)
    expect(counts.LEAD_CONVERTED).toBe(1)
    expect(counts.LEAD_CAPTURED).toBeUndefined()
  })

  it('aggregates first/last touch, campaign filters, projects and unknown attribution with tenant isolation', async () => {
    const { domain, user: owner } = await ownerOf('Analytics Domain')
    const project = await seedProject({ domainId: domain.id, name: 'Marina Towers' })

    async function leadWith(input: {
      projectId?: string | null
      attribution?: {
        firstSource?: string
        firstCampaign?: string
        firstLandingPath?: string
        lastSource?: string
        lastCampaign?: string
        lastLandingPath?: string
      }
      landingPath?: string
      events?: Array<'LEAD_QUALIFIED' | 'LEAD_CONVERTED' | 'LEAD_LOST'>
    }) {
      const customer = await seedCustomer({ domainId: domain.id, email: `${uid()}@example.com` })
      const room = await seedRoom({
        id: uid(),
        domainId: domain.id,
        customerId: customer.id,
        status: 'BOT',
        projectId: input.projectId ?? null,
      })
      if (input.landingPath) {
        await client.chatRoom.update({
          where: { id: room.id },
          data: { landingPath: input.landingPath },
        })
      }
      const lead = await seedLead({
        domainId: domain.id,
        customerId: customer.id,
        roomId: room.id,
        projectId: input.projectId ?? null,
      })
      if (input.attribution) {
        await client.leadAttribution.create({
          data: {
            domainId: domain.id,
            leadId: lead.id,
            firstSource: input.attribution.firstSource ?? null,
            firstCampaign: input.attribution.firstCampaign ?? null,
            firstLandingPath: input.attribution.firstLandingPath ?? null,
            firstTouchAt: new Date(),
            lastSource: input.attribution.lastSource ?? null,
            lastCampaign: input.attribution.lastCampaign ?? null,
            lastLandingPath: input.attribution.lastLandingPath ?? null,
            lastTouchAt: new Date(),
          },
        })
      }
      for (const eventType of input.events ?? []) {
        await client.leadConversionEvent.create({
          data: {
            domainId: domain.id,
            leadId: lead.id,
            roomId: room.id,
            projectId: input.projectId ?? null,
            eventType,
            dedupeKey: `test:${lead.id}:${eventType}`,
          },
        })
      }
      return { room, lead }
    }

    await leadWith({
      projectId: project.id,
      attribution: {
        firstSource: 'google',
        firstCampaign: 'spring',
        firstLandingPath: '/pricing',
        lastSource: 'facebook',
        lastCampaign: 'retargeting',
        lastLandingPath: '/landing',
      },
      landingPath: '/pricing',
      events: ['LEAD_QUALIFIED', 'LEAD_CONVERTED'],
    })
    await leadWith({ landingPath: '/blog', events: ['LEAD_LOST'] })

    // A conversation that never produced a lead still counts on both sides.
    const visitor = await seedCustomer({ domainId: domain.id })
    const visitorRoom = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: visitor.id,
      status: 'BOT',
    })
    await client.chatRoom.update({
      where: { id: visitorRoom.id },
      data: { landingPath: '/other' },
    })

    // Another tenant's data must never appear.
    const other = await seedDomain({ name: 'Other Domain' })
    const otherCustomer = await seedCustomer({ domainId: other.id, email: `${uid()}@example.com` })
    const otherRoom = await seedRoom({
      id: uid(),
      domainId: other.id,
      customerId: otherCustomer.id,
      status: 'BOT',
    })
    const otherLead = await seedLead({
      domainId: other.id,
      customerId: otherCustomer.id,
      roomId: otherRoom.id,
    })
    await client.leadAttribution.create({
      data: {
        domainId: other.id,
        leadId: otherLead.id,
        firstSource: 'google',
        firstTouchAt: new Date(),
        lastSource: 'google',
        lastTouchAt: new Date(),
      },
    })

    setClerk(owner.clerkId)
    expect(await client.chatRoom.count({ where: { domainId: domain.id } })).toBe(3)
    const first = await onGetAnalytics(domain.id, { preset: 'today', touch: 'first' })
    expect(first.ok).toBe(true)
    if (!first.ok) throw new Error(first.error)
    const data = first.data as any

    expect(data.overview.conversations).toBe(3)
    expect(data.overview.capturedLeads).toBe(2)
    expect(data.overview.qualifiedLeads).toBe(1)
    expect(data.overview.convertedLeads).toBe(1)
    expect(data.overview.lostLeads).toBe(1)
    expect(data.overview.conversionRate).toBe(50)

    expect(data.bySource).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'google', leads: 1, converted: 1 }),
        expect.objectContaining({ key: 'Unattributed', leads: 1, lost: 1 }),
      ])
    )
    expect(data.byCampaign).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'spring', leads: 1 })])
    )
    expect(data.landingPages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '/pricing', conversations: 1, leads: 1 }),
        expect.objectContaining({ path: '/blog', conversations: 1, leads: 0 }),
        expect.objectContaining({ path: 'Unattributed', conversations: 0, leads: 1 }),
      ])
    )
    expect(data.projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ projectId: project.id, name: 'Marina Towers', leads: 1 }),
        expect.objectContaining({ projectId: '__unassigned__', leads: 1 }),
      ])
    )

    // Last touch is a different grouping for the same lead cohort.
    const last = await onGetAnalytics(domain.id, { preset: 'today', touch: 'last' })
    expect(last.ok).toBe(true)
    if (!last.ok) throw new Error(last.error)
    expect((last.data as any).bySource).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'facebook', leads: 1 })])
    )

    // Campaign filter narrows source/medium and campaign rows.
    const filtered = await onGetAnalytics(domain.id, {
      preset: 'today',
      touch: 'last',
      campaign: 'retargeting',
    })
    expect(filtered.ok).toBe(true)
    if (!filtered.ok) throw new Error(filtered.error)
    expect((filtered.data as any).bySource).toEqual([
      expect.objectContaining({ key: 'facebook', leads: 1 }),
    ])
    expect((filtered.data as any).campaigns).toEqual([
      expect.objectContaining({ key: 'retargeting', leads: 1 }),
    ])

    // AGENT cannot read company-level attribution analytics.
    await agentOf(domain.id)
    const agent = await client.domainMember.findFirstOrThrow({
      where: { domainId: domain.id, role: 'AGENT' },
      include: { user: true },
    })
    setClerk(agent.user.clerkId)
    const forbidden = await onGetAnalytics(domain.id, { preset: 'today', touch: 'last' })
    expect(forbidden.ok).toBe(false)
    if (forbidden.ok) throw new Error('expected forbidden')
    expect(forbidden.error).toBe('FORBIDDEN')
  })
})
