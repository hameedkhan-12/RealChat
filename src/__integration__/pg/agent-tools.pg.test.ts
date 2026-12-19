import { describe, it, expect, afterEach } from 'vitest'
import { client } from '@/lib/prisma'
import { AGENT_TOOLS, runAgentTool, type AgentContext } from '@/server/agent/tools'
import { uid, seedDomain, seedCustomer, seedRoom, seedProject, seedKnowledgeItem, cleanup } from './seed'

async function setup(status: 'BOT' | 'LIVE' = 'BOT') {
  const domain = await seedDomain()
  await client.domain.update({ where: { id: domain.id }, data: { availabilityConfigured: true, timezone: 'UTC' } })
  await client.availabilityRule.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ domainId: domain.id, weekday, startMinute: 0, endMinute: 1440 })),
  })
  const customer = await seedCustomer({ domainId: domain.id })
  const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status, lastActivityAt: new Date() })
  const ctx: AgentContext = { domainId: domain.id, roomId: room.id, channel: 'WIDGET', now: new Date() }
  return { domain, customer, room, ctx }
}

const json = (content: string) => JSON.parse(content) as Record<string, any>

describe('AI agent tools (real PostgreSQL)', () => {
  afterEach(async () => {
    await cleanup()
  })

  it('exposes strict, provider-neutral schemas', () => {
    expect(AGENT_TOOLS.map((t) => t.name)).toEqual([
      'search_knowledge',
      'list_projects',
      'find_units',
      'save_lead_details',
      'find_visit_slots',
      'book_visit',
      'handoff_to_human',
    ])
    for (const tool of AGENT_TOOLS) {
      expect(tool.inputSchema.additionalProperties).toBe(false)
      for (const key of tool.inputSchema.required) expect(tool.inputSchema.properties).toHaveProperty(key)
    }
  })

  it('lists only active public projects and searches only this tenant', async () => {
    const { domain, ctx } = await setup()
    const other = await seedDomain()
    await seedProject({ domainId: domain.id, name: 'Skyline Heights' })
    await seedProject({ domainId: domain.id, name: 'Draft Tower', status: 'DRAFT' })
    await seedKnowledgeItem({ domainId: domain.id, title: 'Payment plan', content: 'Installments over 3 years' })
    await seedKnowledgeItem({ domainId: other.id, title: 'Payment plan', content: 'Secret competitor plan' })

    const projects = json((await runAgentTool(ctx, 'list_projects', {})).content)
    expect(projects.projects.map((p: { name: string }) => p.name)).toEqual(['Skyline Heights'])

    const search = json((await runAgentTool(ctx, 'search_knowledge', { query: 'payment plan installments' })).content)
    expect(search.results).toHaveLength(1)
    expect(search.results[0].content).toContain('3 years')
  })

  it('saves contact and qualification, links the project and creates one lead', async () => {
    const { domain, customer, room, ctx } = await setup()
    const project = await seedProject({ domainId: domain.id, name: 'Skyline Heights', aliases: ['skyline'] })

    const first = await runAgentTool(ctx, 'save_lead_details', { budget: 'PKR 2-3 crore', propertyType: 'apartment' })
    expect(json(first.content)).toMatchObject({ saved: true, leadCaptured: false })

    const second = await runAgentTool(ctx, 'save_lead_details', {
      name: 'Ali',
      phone: '+92 300 1234567',
      project: 'skyline',
      purpose: 'investment',
    })
    expect(second.effect).toBe('lead_saved')
    expect(json(second.content)).toMatchObject({ leadCaptured: true, project: 'Skyline Heights' })

    await runAgentTool(ctx, 'save_lead_details', { name: 'Someone Else' })

    const saved = await client.customer.findUniqueOrThrow({ where: { id: customer.id } })
    expect(saved.phone).toBe('+923001234567')
    expect(saved.name).toBe(customer.name ?? 'Ali')
    expect((await client.chatRoom.findUniqueOrThrow({ where: { id: room.id } })).projectId).toBe(project.id)
    await expect(client.leadQualification.findUniqueOrThrow({ where: { roomId: room.id } })).resolves.toMatchObject({
      budget: 'PKR 2-3 crore',
      propertyType: 'apartment',
      purpose: 'investment',
    })
    expect(await client.lead.count({ where: { roomId: room.id } })).toBe(1)
  })

  it('rejects bad input and refuses writes after a person takes over', async () => {
    const { ctx } = await setup('LIVE')
    const bad = await runAgentTool(ctx, 'save_lead_details', { phone: 'abc' })
    expect(bad.isError).toBe(true)
    expect(json(bad.content).error).toBe('INVALID_INPUT')

    const extra = await runAgentTool(ctx, 'list_projects', { domainId: 'x' })
    expect(json(extra.content).error).toBe('INVALID_INPUT')

    const blocked = await runAgentTool(ctx, 'save_lead_details', { budget: '1 crore' })
    expect(json(blocked.content).error).toBe('A_PERSON_HAS_TAKEN_OVER')

    expect(json((await runAgentTool(ctx, 'nope', {})).content).error).toBe('UNKNOWN_TOOL')
  })

  it('finds open slots and books one, then reports a taken slot', async () => {
    const { room, ctx } = await setup()
    const found = json((await runAgentTool(ctx, 'find_visit_slots', { days: 3 })).content)
    expect(found.timezone).toBe('UTC')
    expect(found.slots.length).toBeGreaterThan(0)
    const startsAt = found.slots[found.slots.length - 1].startsAt as string
    expect(new Date(startsAt).getTime()).toBeGreaterThan(Date.now())

    const booked = await runAgentTool(ctx, 'book_visit', { startsAt, name: 'Ali', email: 'ali@example.com' })
    expect(booked.effect).toBe('booked')
    expect(json(booked.content)).toMatchObject({ booked: true, startsAt })
    expect(await client.booking.count({ where: { domainId: ctx.domainId } })).toBe(1)

    const again = await runAgentTool(ctx, 'book_visit', { startsAt, name: 'Sara', email: 'sara@example.com' })
    expect(again.isError).toBe(false)
    expect(json(again.content).booked).toBe(false)
  })

  it('hands off to a person once and notes the reason on the lead', async () => {
    const { room, ctx } = await setup()
    await runAgentTool(ctx, 'save_lead_details', { phone: '+923001234567' })

    const handed = await runAgentTool(ctx, 'handoff_to_human', { reason: 'Wants to negotiate the price' })
    expect(handed.effect).toBe('handoff')
    expect(json(handed.content)).toMatchObject({ handedOff: true, officeOpen: true, contactKnown: true })
    expect((await client.chatRoom.findUniqueOrThrow({ where: { id: room.id } })).status).toBe('WAITING_AGENT')

    const lead = await client.lead.findUniqueOrThrow({ where: { roomId: room.id } })
    const notes = await client.leadActivity.findMany({ where: { leadId: lead.id, type: 'NOTE_ADDED' } })
    expect(notes.map((n) => n.metadata)).toContainEqual({ handoffRequestedBy: 'ai_agent', reason: 'Wants to negotiate the price' })

    // The room is no longer the bot's: a second handoff is refused.
    const again = await runAgentTool(ctx, 'handoff_to_human', { reason: 'again' })
    expect(json(again.content).error).toBe('A_PERSON_HAS_TAKEN_OVER')
  })
})
