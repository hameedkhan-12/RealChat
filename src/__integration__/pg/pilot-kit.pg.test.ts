import { describe, it, expect, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { importKnowledge, importProjects } from '@/server/imports'
import { previewSalesAgent, setAgentProviderForTests } from '@/server/agent/run'
import { goLiveChecks } from '@/server/agent/go-live'
import { onPreviewAiAgent, onGetAiAgentSettings } from '@/actions/ai-agent'
import { onImportRealEstateProjects } from '@/actions/projects'
import type { AgentProvider, ModelTurn } from '@/server/agent/provider'
import { uid, seedDomain, seedUser, seedDomainMember, seedProject, cleanup } from './seed'

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }

function scripted(turns: ModelTurn[]): AgentProvider {
  return {
    name: 'fake',
    model: 'fake-model',
    start: () => {
      let i = 0
      return { next: async () => turns[i++] ?? Promise.reject(new Error('script exhausted')) }
    },
  }
}
const call = (name: string, input: unknown): ModelTurn => ({
  stop: 'tool_use',
  text: '',
  toolCalls: [{ id: `t-${name}`, name, input }],
  usage,
  model: 'fake-model',
})
const say = (text: string): ModelTurn => ({ stop: 'end', text, toolCalls: [], usage, model: 'fake-model' })

async function member(domainId: string, role: 'OWNER' | 'AGENT') {
  const user = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId, userId: user.id, role })
  vi.mocked(currentUser).mockResolvedValue({ id: user.clerkId } as never)
  return user
}

describe('pilot kit (real PostgreSQL)', () => {
  afterEach(async () => {
    setAgentProviderForTests(undefined)
    await cleanup()
  })

  it('imports projects: preview first, creates and updates, all rows or none', async () => {
    const domain = await seedDomain()
    await seedProject({ domainId: domain.id, name: 'Skyline Heights', slug: 'skyline-heights', status: 'DRAFT' })
    const csv = [
      'Name,Type,City,Location,Price From,Currency,Description,Aliases',
      'Skyline Heights,residential,Lahore,DHA Phase 6,2.5 crore,PKR,"2 and 3 bed, possession 2027",Skyline|سکائی لائن',
      'Business Bay Tower,Commercial,Karachi,Clifton,1.2 crore,PKR,Shops,',
    ].join('\n')

    const preview = await importProjects(domain.id, csv, false)
    expect(preview).toMatchObject({ total: 2, created: 1, updated: 1, errors: [], committed: false })
    expect(await client.realEstateProject.count({ where: { domainId: domain.id } })).toBe(1)

    await expect(importProjects(domain.id, csv, true)).resolves.toMatchObject({ committed: true })
    const skyline = await client.realEstateProject.findFirstOrThrow({ where: { domainId: domain.id, slug: 'skyline-heights' } })
    expect(skyline).toMatchObject({ status: 'ACTIVE', city: 'Lahore', priceFrom: '2.5 crore', aliases: ['Skyline', 'سکائی لائن'] })
    await expect(
      client.realEstateProject.findFirstOrThrow({ where: { domainId: domain.id, name: 'Business Bay Tower' } })
    ).resolves.toMatchObject({ type: 'COMMERCIAL', slug: 'business-bay-tower', status: 'ACTIVE' })

    const bad = ['name,type', 'New One,castle', ',residential', 'Dup,land', 'dup,land'].join('\n')
    const report = await importProjects(domain.id, bad, true)
    expect(report.committed).toBe(false)
    expect(report.errors.map((e) => e.row)).toEqual([2, 3, 5])
    expect(await client.realEstateProject.count({ where: { domainId: domain.id } })).toBe(2)

    await expect(importProjects(domain.id, 'city\nLahore', false)).resolves.toMatchObject({
      errors: [{ row: 0, message: 'Missing column: name.' }],
    })
  })

  it('imports FAQs as question/answer, linked to projects by name or alias, updating by title', async () => {
    const domain = await seedDomain()
    const project = await seedProject({ domainId: domain.id, name: 'Skyline Heights', aliases: ['skyline'] })
    const csv = [
      'question,answer,project,category',
      'What payment plans do you offer?,"25% down, 12 quarterly instalments",skyline,Payment',
      'Where is your office?,"DHA Phase 6, Lahore",,Company',
    ].join('\n')
    await expect(importKnowledge(domain.id, csv, true)).resolves.toMatchObject({ created: 2, updated: 0, committed: true })
    const plan = await client.knowledgeItem.findFirstOrThrow({ where: { domainId: domain.id, title: 'What payment plans do you offer?' } })
    expect(plan).toMatchObject({ projectId: project.id, category: 'Payment', isActive: true })

    const again = csv.replace('12 quarterly', '16 quarterly')
    await expect(importKnowledge(domain.id, again, true)).resolves.toMatchObject({ created: 0, updated: 2 })
    expect((await client.knowledgeItem.findUniqueOrThrow({ where: { id: plan.id } })).content).toContain('16 quarterly')

    const unknown = await importKnowledge(domain.id, 'title,content,project\nX,Y,Nowhere Towers', true)
    expect(unknown.errors[0]).toEqual({ row: 2, message: 'no project named "Nowhere Towers"' })
  })

  it('only owners can import', async () => {
    const domain = await seedDomain()
    await member(domain.id, 'AGENT')
    const res = await onImportRealEstateProjects(domain.id, 'name\nX', true)
    expect(res.ok).toBe(false)
    expect(await client.realEstateProject.count({ where: { domainId: domain.id } })).toBe(0)
  })

  it('test chat runs with the agent off, simulates writes, and is metered as preview', async () => {
    const domain = await seedDomain({ name: 'Skyline Realty' })
    await seedProject({ domainId: domain.id, name: 'Skyline Heights' })
    const result = await previewSalesAgent({
      domainId: domain.id,
      channel: 'WHATSAPP',
      transcript: [{ role: 'user', text: 'Skyline mein apartment chahiye, mera number 03001234567' }],
      instructions: 'Mention weekend tours.',
      provider: scripted([
        { ...call('list_projects', {}), toolCalls: [
          { id: 'a', name: 'list_projects', input: {} },
          { id: 'b', name: 'save_lead_details', input: { phone: '03001234567', project: 'Skyline Heights' } },
          { id: 'c', name: 'handoff_to_human', input: { reason: 'Wants a call' } },
        ] },
        say('Shukriya! Hamari team aap ko call karegi.'),
      ]),
    })
    expect(result).toMatchObject({ status: 'replied', handedOff: true, effects: ['lead_saved', 'handoff'] })
    if (result.status !== 'replied') throw new Error('expected a reply')
    expect(result.trace.map((t) => t.name)).toEqual(['list_projects', 'save_lead_details', 'handoff_to_human'])
    expect(JSON.parse(result.trace[0].result).projects[0].name).toBe('Skyline Heights')
    expect(JSON.parse(result.trace[1].result)).toMatchObject({ ok: true, testChat: expect.stringContaining('Simulated') })

    // Nothing real happened.
    expect(await client.customer.count({ where: { domainId: domain.id } })).toBe(0)
    expect(await client.lead.count({ where: { domainId: domain.id } })).toBe(0)
    const events = await client.aiUsageEvent.findMany({ where: { domainId: domain.id } })
    expect(events).toEqual([expect.objectContaining({ outcome: 'preview', roomId: null, channel: 'WHATSAPP' })])
  })

  it('test chat action is owner-only and validates the conversation', async () => {
    const domain = await seedDomain()
    setAgentProviderForTests(scripted([say('Hi!')]))
    await member(domain.id, 'AGENT')
    expect((await onPreviewAiAgent(domain.id, { messages: [{ role: 'user', text: 'hi' }] })).ok).toBe(false)

    await member(domain.id, 'OWNER')
    const endsWithBot = await onPreviewAiAgent(domain.id, { messages: [{ role: 'assistant', text: 'hello' }] })
    expect(endsWithBot.ok).toBe(false)
    const ok = await onPreviewAiAgent(domain.id, { messages: [{ role: 'user', text: 'hi' }] })
    expect(ok.ok && ok.data).toMatchObject({ status: 'replied', reply: 'Hi!' })
  })

  it('go-live checklist reflects setup, and the settings overview includes it', async () => {
    const domain = await seedDomain()
    const keys = (checks: Awaited<ReturnType<typeof goLiveChecks>>) =>
      Object.fromEntries(checks.map((c) => [c.key, c.done]))

    expect(keys(await goLiveChecks(domain.id))).toMatchObject({
      provider: false,
      projects: false,
      knowledge: false,
      tested: false,
      enabled: false,
    })

    setAgentProviderForTests(scripted([say('Hi')]))
    await seedProject({ domainId: domain.id, name: 'Skyline Heights' })
    await client.domain.update({ where: { id: domain.id }, data: { notificationEmails: ['sales@example.com'], availabilityConfigured: true } })
    await client.chatBot.create({ data: { domainId: domain.id, aiAgentEnabled: true } })
    await previewSalesAgent({ domainId: domain.id, channel: 'WIDGET', transcript: [{ role: 'user', text: 'hi' }] })

    await member(domain.id, 'AGENT')
    const overview = await onGetAiAgentSettings(domain.id)
    if (!overview.ok) throw new Error('overview failed')
    expect(keys(overview.data.checks)).toMatchObject({
      provider: true,
      projects: true,
      knowledge: false,
      hours: true,
      notifications: true,
      tested: true,
      enabled: true,
    })
    // Previews do not count as replies.
    expect(overview.data.usage.replies).toBe(0)
  })
})
