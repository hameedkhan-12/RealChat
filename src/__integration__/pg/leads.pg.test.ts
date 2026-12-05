import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { hashToken } from '@/lib/session'
import { POST as message } from '@/app/api/widget/message/route'
import { GET as widgetConfig } from '@/app/api/widget/config/route'
import {
  onAddLeadNote,
  onAssignLead,
  onChangeLeadStatus,
  onCompleteLeadFollowUp,
  onCancelLeadFollowUp,
  onCreateLeadFollowUp,
  onGetLeadActivity,
  onGetLeadDetail,
  onGetLeadPipeline,
  onListLeadFollowUps,
  onListLeads,
} from '@/actions/leads'
import { processFollowUpReminders } from '@/server/leads'
import { retrieveKnowledge } from '@/server/knowledge-retrieval'
import {
  uid,
  seedDomain,
  seedUser,
  seedDomainMember,
  seedCustomer,
  seedRoom,
  seedFlowStep,
  seedProject,
  seedLead,
  seedFollowUp,
  seedKnowledgeItem,
  cleanup,
} from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

function setClerk(clerkId: string | null) {
  vi.mocked(currentUser).mockResolvedValue(clerkId ? ({ id: clerkId } as any) : null)
}

async function ownerOf(domainName = 'Domain') {
  const domain = await seedDomain({ name: domainName })
  const user = await seedUser({ email: 'owner@example.com' })
  await seedDomainMember({ domainId: domain.id, userId: user.id, role: 'OWNER' })
  return { domain, user }
}

async function agentOf(domainId: string, name = 'Agent') {
  const user = await seedUser({ fullname: name, email: `${uid()}@example.com` })
  await seedDomainMember({ domainId, userId: user.id, role: 'AGENT' })
  return user
}

async function seedLeadFor(domainId: string, ownerUserId?: string) {
  const customer = await seedCustomer({
    domainId,
    name: 'Lead Customer',
    email: `${uid()}@example.com`,
  })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'BOT' })
  const lead = await seedLead({
    domainId,
    customerId: customer.id,
    roomId: room.id,
    assignedToUserId: ownerUserId ?? null,
  })
  return { customer, room, lead }
}

function makeReq(token: string, body: Record<string, unknown>) {
  return new Request('http://localhost/api/widget/message', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify(body),
  })
}

function answer(token: string, stepKey: string, value: unknown) {
  return message(makeReq(token, { kind: 'FLOW_ANSWER', stepKey, answer: value }))
}

describe('lead capture from the visitor journey (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  async function flowRoom(opts: { withContact: boolean }) {
    const { domain } = await ownerOf()
    const customer = await seedCustomer({ domainId: domain.id, name: 'Visitor' })
    const steps = opts.withContact
      ? [
          {
            key: 'email',
            position: 1,
            type: 'EMAIL' as const,
            prompt: 'Your email?',
            mapsTo: 'EMAIL' as const,
          },
          {
            key: 'project',
            position: 2,
            type: 'CHOICE' as const,
            prompt: 'Which project?',
            qualificationField: 'PROJECT' as const,
          },
        ]
      : [
          {
            key: 'project',
            position: 1,
            type: 'CHOICE' as const,
            prompt: 'Which project?',
            qualificationField: 'PROJECT' as const,
          },
        ]
    for (const step of steps) await seedFlowStep({ domainId: domain.id, ...step })
    const token = `tok-${uid()}`
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'BOT',
      currentStepKey: opts.withContact ? 'email' : 'project',
      sessionTokenHash: hashToken(token),
      consentAt: new Date(),
    })
    return { domain, customer, room, token }
  }

  it('creates one lead when contact information is captured, replays idempotently, and keeps the project association current', async () => {
    const { domain, room, token } = await flowRoom({ withContact: true })
    const project = await seedProject({
      domainId: domain.id,
      name: 'Al Sana Heights',
      slug: 'al-sana-heights',
    })

    const first = await answer(token, 'email', 'lead@example.com')
    expect(first.status).toBe(200)
    let leads = await client.lead.findMany({ where: { roomId: room.id } })
    expect(leads).toHaveLength(1)
    expect(leads[0]).toMatchObject({ status: 'NEW', projectId: null })

    // Replaying the accepted answer must not create another lead or history row.
    const replay = await answer(token, 'email', 'lead@example.com')
    expect(replay.status).toBe(200)
    leads = await client.lead.findMany({ where: { roomId: room.id } })
    expect(leads).toHaveLength(1)
    expect(await client.leadStageHistory.count({ where: { leadId: leads[0].id } })).toBe(1)
    expect(await client.leadActivity.count({ where: { leadId: leads[0].id, type: 'LEAD_CREATED' } })).toBe(1)

    // A later project selection is reflected on the existing lead.
    const projectAnswer = await answer(token, 'project', 'Al Sana Heights')
    expect(projectAnswer.status).toBe(200)
    const fresh = await client.lead.findUnique({ where: { id: leads[0].id } })
    expect(fresh?.projectId).toBe(project.id)
  })

  it('does not create a lead for a conversation without contact information', async () => {
    const { domain, room, token } = await flowRoom({ withContact: false })
    await seedProject({ domainId: domain.id, name: 'Al Sana Heights', slug: 'al-sana-heights' })

    const res = await answer(token, 'project', 'Al Sana Heights')
    expect(res.status).toBe(200)
    expect(await client.lead.count({ where: { roomId: room.id } })).toBe(0)
  })
})

describe('sales pipeline transitions (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('applies valid transitions, records history and ignores a repeated status', async () => {
    const { domain, user } = await ownerOf()
    setClerk(user.clerkId)
    const { lead } = await seedLeadFor(domain.id)

    const moved = await onChangeLeadStatus(lead.id, { status: 'CONTACTED', note: 'Called' })
    expect(moved.ok).toBe(true)
    if (moved.ok) expect((moved.data as any).changed).toBe(true)

    const history = await client.leadStageHistory.findMany({
      where: { leadId: lead.id },
      orderBy: { createdAt: 'asc' },
    })
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ fromStatus: 'NEW', toStatus: 'CONTACTED', note: 'Called' })

    // Repeating the current stage is a no-op, not a second history row.
    const again = await onChangeLeadStatus(lead.id, { status: 'CONTACTED' })
    expect(again.ok).toBe(true)
    if (again.ok) expect((again.data as any).changed).toBe(false)
    expect(await client.leadStageHistory.count({ where: { leadId: lead.id } })).toBe(1)
  })

  it('rejects an invalid transition without changing the lead', async () => {
    const { domain, user } = await ownerOf()
    setClerk(user.clerkId)
    const { lead } = await seedLeadFor(domain.id)

    const res = await onChangeLeadStatus(lead.id, { status: 'NEGOTIATION' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe('INVALID_LEAD_TRANSITION')
    const fresh = await client.lead.findUnique({ where: { id: lead.id } })
    expect(fresh?.status).toBe('NEW')
    expect(await client.leadStageHistory.count({ where: { leadId: lead.id } })).toBe(0)
  })

  it('lets only an OWNER re-open a terminal lead, and records the transition', async () => {
    const { domain, user: owner } = await ownerOf()
    const agent = await agentOf(domain.id)
    const { lead } = await seedLeadFor(domain.id)
    await client.lead.update({ where: { id: lead.id }, data: { status: 'CONVERTED' } })

    setClerk(agent.clerkId)
    const denied = await onChangeLeadStatus(lead.id, { status: 'QUALIFIED' })
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.error).toBe('INVALID_LEAD_TRANSITION')

    setClerk(owner.clerkId)
    const reopened = await onChangeLeadStatus(lead.id, { status: 'QUALIFIED', note: 'Re-engaged' })
    expect(reopened.ok).toBe(true)
    const fresh = await client.lead.findUnique({ where: { id: lead.id } })
    expect(fresh?.status).toBe('QUALIFIED')
    expect(fresh?.convertedAt).toBeNull()
    const last = await client.leadStageHistory.findFirst({
      where: { leadId: lead.id },
      orderBy: { createdAt: 'desc' },
    })
    expect(last).toMatchObject({ fromStatus: 'CONVERTED', toStatus: 'QUALIFIED' })
  })
})

describe('lead assignment and notes (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('lets an OWNER assign a same-domain agent and records the activity', async () => {
    const { domain, user } = await ownerOf()
    const agent = await agentOf(domain.id)
    setClerk(user.clerkId)
    const { lead } = await seedLeadFor(domain.id)

    const res = await onAssignLead(lead.id, { assignedToUserId: agent.id })
    expect(res.ok).toBe(true)
    const fresh = await client.lead.findUnique({ where: { id: lead.id } })
    expect(fresh?.assignedToUserId).toBe(agent.id)
    const activity = await client.leadActivity.findFirst({
      where: { leadId: lead.id, type: 'ASSIGNED' },
    })
    expect(activity).not.toBeNull()
  })

  it('rejects cross-tenant assignment and AGENT assignment to another user', async () => {
    const { domain, user } = await ownerOf()
    const outsider = await agentOf((await seedDomain()).id)
    const agent = await agentOf(domain.id)
    setClerk(user.clerkId)
    const { lead } = await seedLeadFor(domain.id)

    const cross = await onAssignLead(lead.id, { assignedToUserId: outsider.id })
    expect(cross.ok).toBe(false)
    if (!cross.ok) expect(cross.error).toBe('AGENT_NOT_IN_DOMAIN')

    setClerk(agent.clerkId)
    const peer = await agentOf(domain.id)
    const forbidden = await onAssignLead(lead.id, { assignedToUserId: peer.id })
    expect(forbidden.ok).toBe(false)
    if (!forbidden.ok) expect(forbidden.error).toBe('FORBIDDEN')

    const self = await onAssignLead(lead.id, { assignedToUserId: agent.id })
    expect(self.ok).toBe(true)
  })

  it('records notes in activity without exposing them to AI retrieval or the widget config', async () => {
    const { domain, user } = await ownerOf()
    const publicKey = 'abcdef0123456789abcdef0123456789'
    await client.domain.update({ where: { id: domain.id }, data: { publicKey } })
    setClerk(user.clerkId)
    const { lead } = await seedLeadFor(domain.id)
    const secret = `CONFIDENTIAL-${uid()}`
    await seedKnowledgeItem({ domainId: domain.id, title: 'Public', content: 'Public knowledge' })

    const note = await onAddLeadNote(lead.id, secret)
    expect(note.ok).toBe(true)
    const activities = await client.leadActivity.findMany({ where: { leadId: lead.id } })
    expect(activities.some((a) => a.type === 'NOTE_ADDED' && a.note === secret)).toBe(true)

    const retrieval = await retrieveKnowledge({ domainId: domain.id, question: secret })
    expect(retrieval.candidates.every((c) => !c.content.includes(secret))).toBe(true)

    const res = await widgetConfig(
      new Request(`http://localhost/api/widget/config?key=${publicKey}`)
    )
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).not.toContain(secret)
  })
})

describe('follow-up tasks (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('creates, lists, completes and cancels follow-ups with activity history', async () => {
    const { domain, user } = await ownerOf()
    const agent = await agentOf(domain.id)
    setClerk(agent.clerkId)
    const { lead } = await seedLeadFor(domain.id, agent.id)

    const created = await onCreateLeadFollowUp(lead.id, {
      title: 'Call customer',
      description: 'Discuss payment plan',
      dueAt: new Date(Date.now() + 60 * 60 * 1000),
    })
    expect(created.ok).toBe(true)
    const followUp = (created as any).data
    expect(followUp).toMatchObject({ status: 'PENDING', assignedToUserId: agent.id })

    const upcoming = await onListLeadFollowUps(domain.id, { scope: 'upcoming' })
    expect(upcoming.ok).toBe(true)
    expect((upcoming as any).data.items.map((i: any) => i.id)).toContain(followUp.id)

    const completed = await onCompleteLeadFollowUp(followUp.id)
    expect(completed.ok).toBe(true)
    expect((completed as any).data.followUp.status).toBe('COMPLETED')

    // Completing again has no duplicate side effect.
    const again = await onCompleteLeadFollowUp(followUp.id)
    expect(again.ok).toBe(true)
    expect((again as any).data.changed).toBe(false)
    expect(
      await client.leadActivity.count({
        where: { leadId: lead.id, type: 'FOLLOW_UP_COMPLETED' },
      })
    ).toBe(1)

    const second = await onCreateLeadFollowUp(lead.id, {
      title: 'Share brochure',
      dueAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    })
    const cancelled = await onCancelLeadFollowUp((second as any).data.id)
    expect(cancelled.ok).toBe(true)
    expect((cancelled as any).data.followUp.status).toBe('CANCELLED')

    const cancelCompleted = await onCancelLeadFollowUp(followUp.id)
    expect(cancelCompleted.ok).toBe(false)
    if (!cancelCompleted.ok) expect(cancelCompleted.error).toBe('FOLLOW_UP_COMPLETED')
  })

  it('lets an agent manage only their own tasks and blocks cross-tenant access', async () => {
    const { domain } = await ownerOf()
    const agentA = await agentOf(domain.id, 'Agent A')
    const agentB = await agentOf(domain.id, 'Agent B')
    const { lead } = await seedLeadFor(domain.id, agentA.id)

    setClerk(agentA.clerkId)
    const created = await onCreateLeadFollowUp(lead.id, {
      title: 'A task',
      dueAt: new Date(Date.now() + 60 * 60 * 1000),
    })
    const followUpId = (created as any).data.id

    setClerk(agentB.clerkId)
    const denied = await onCompleteLeadFollowUp(followUpId)
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.error).toBe('NOT_FOLLOW_UP_OWNER')

    // Agent B's list is scoped to their own tasks.
    const list = await onListLeadFollowUps(domain.id, { scope: 'all' })
    expect((list as any).data.items).toHaveLength(0)

    const outsider = await agentOf((await seedDomain()).id)
    setClerk(outsider.clerkId)
    const cross = await onCompleteLeadFollowUp(followUpId)
    expect(cross.ok).toBe(false)
    if (!cross.ok) expect(cross.error).toBe('FORBIDDEN')
  })

  it('identifies overdue follow-ups', async () => {
    const { domain, user } = await ownerOf()
    setClerk(user.clerkId)
    const { lead } = await seedLeadFor(domain.id, user.id)
    const overdue = await seedFollowUp({
      domainId: domain.id,
      leadId: lead.id,
      assignedToUserId: user.id,
      title: 'Overdue call',
      dueAt: new Date(Date.now() - 60 * 60 * 1000),
    })
    await seedFollowUp({
      domainId: domain.id,
      leadId: lead.id,
      assignedToUserId: user.id,
      title: 'Future call',
      dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })

    const res = await onListLeadFollowUps(domain.id, { scope: 'overdue' })
    expect(res.ok).toBe(true)
    expect((res as any).data.items.map((i: any) => i.id)).toEqual([overdue.id])
    expect((res as any).data.counts.overdue).toBe(1)
  })
})

describe('follow-up reminder reliability (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  async function reminderFixture() {
    const { domain } = await ownerOf()
    const agent = await seedUser({ email: 'agent@example.com', fullname: 'Reminder Agent' })
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    const { lead } = await seedLeadFor(domain.id, agent.id)
    const followUp = await seedFollowUp({
      domainId: domain.id,
      leadId: lead.id,
      assignedToUserId: agent.id,
      title: 'Call tomorrow',
      dueAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    })
    return { domain, agent, followUp }
  }

  it('sends once, then never repeats for the same follow-up', async () => {
    const { followUp } = await reminderFixture()
    const send = vi.fn().mockResolvedValue(undefined)

    const first = await processFollowUpReminders({ send })
    expect(first.sent).toContain(followUp.id)
    expect(send).toHaveBeenCalledTimes(1)
    const fresh = await client.leadFollowUp.findUnique({ where: { id: followUp.id } })
    expect(fresh?.reminderSentAt).not.toBeNull()

    const second = await processFollowUpReminders({ send })
    expect(second.sent).not.toContain(followUp.id)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('does not claim the same reminder twice under concurrent cron runs', async () => {
    const { followUp } = await reminderFixture()
    const delays: string[] = []
    const send = vi.fn(async (mail: any) => {
      delays.push(mail.to[0])
      await new Promise((resolve) => setTimeout(resolve, 40))
    })

    const [a, b] = await Promise.all([
      processFollowUpReminders({ send }),
      processFollowUpReminders({ send }),
    ])
    expect([...a.sent, ...b.sent].filter((id) => id === followUp.id)).toHaveLength(1)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps the task PENDING on email failure and retries on the next run', async () => {
    const { followUp } = await reminderFixture()
    const failing = vi.fn().mockRejectedValue(new Error('SMTP down'))

    const failed = await processFollowUpReminders({ send: failing })
    expect(failed.failed).toContain(followUp.id)
    let fresh = await client.leadFollowUp.findUnique({ where: { id: followUp.id } })
    expect(fresh?.status).toBe('PENDING')
    expect(fresh?.reminderSentAt).toBeNull()
    expect(fresh?.reminderClaimedAt).toBeNull()

    const send = vi.fn().mockResolvedValue(undefined)
    const retried = await processFollowUpReminders({ send })
    expect(retried.sent).toContain(followUp.id)
    fresh = await client.leadFollowUp.findUnique({ where: { id: followUp.id } })
    expect(fresh?.status).toBe('PENDING')
    expect(fresh?.reminderSentAt).not.toBeNull()
  })

  it('excludes completed and cancelled tasks from reminders', async () => {
    const { domain, agent, followUp } = await reminderFixture()
    const { lead } = await seedLeadFor(domain.id, agent.id)
    const completed = await seedFollowUp({
      domainId: domain.id,
      leadId: lead.id,
      assignedToUserId: agent.id,
      title: 'Done',
      dueAt: new Date(Date.now() + 60 * 60 * 1000),
      status: 'COMPLETED',
    })
    const cancelled = await seedFollowUp({
      domainId: domain.id,
      leadId: lead.id,
      assignedToUserId: agent.id,
      title: 'Cancelled',
      dueAt: new Date(Date.now() + 60 * 60 * 1000),
      status: 'CANCELLED',
    })
    const send = vi.fn().mockResolvedValue(undefined)

    const result = await processFollowUpReminders({ send })
    const sent = new Set(result.sent)
    expect(sent.has(followUp.id)).toBe(true)
    expect(sent.has(completed.id)).toBe(false)
    expect(sent.has(cancelled.id)).toBe(false)
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('lead dashboard queries and tenant isolation (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('returns pipeline counts, paginates the list and exposes detail with activity', async () => {
    const { domain, user } = await ownerOf()
    setClerk(user.clerkId)
    const first = await seedLeadFor(domain.id, user.id)
    const second = await seedLeadFor(domain.id)
    await client.lead.update({ where: { id: second.lead.id }, data: { status: 'QUALIFIED' } })
    await onAddLeadNote(first.lead.id, 'First note')

    const pipeline = await onGetLeadPipeline(domain.id)
    expect(pipeline.ok).toBe(true)
    const stages = (pipeline as any).data.stages
    expect(stages.find((s: any) => s.status === 'NEW').count).toBe(1)
    expect(stages.find((s: any) => s.status === 'QUALIFIED').count).toBe(1)

    const pageOne = await onListLeads(domain.id, {}, undefined, 1)
    expect(pageOne.ok).toBe(true)
    expect((pageOne as any).data.items).toHaveLength(1)
    expect((pageOne as any).data.nextCursor).toBeTruthy()

    const pageTwo = await onListLeads(
      domain.id,
      {},
      (pageOne as any).data.nextCursor,
      1
    )
    expect((pageTwo as any).data.items).toHaveLength(1)
    expect((pageTwo as any).data.items[0].id).not.toBe(
      (pageOne as any).data.items[0].id
    )

    const detail = await onGetLeadDetail(first.customer.id)
    expect(detail.ok).toBe(true)
    const data = (detail as any).data
    expect(data.lead.id).toBe(first.lead.id)
    expect(data.members.map((m: any) => m.userId)).toContain(user.id)
    expect(data.lead.activities.some((a: any) => a.type === 'NOTE_ADDED')).toBe(true)

    const activity = await onGetLeadActivity(first.lead.id)
    expect(activity.ok).toBe(true)
    expect((activity as any).data.items.length).toBeGreaterThan(0)
  })

  it('denies another tenant every lead read and write through guessed ids', async () => {
    const { domain, user } = await ownerOf('Tenant A')
    const { user: outsider } = await ownerOf('Tenant B')
    const { lead, customer } = await seedLeadFor(domain.id)
    setClerk(outsider.clerkId)

    for (const res of [
      await onListLeads(domain.id),
      await onGetLeadPipeline(domain.id),
      await onGetLeadDetail(customer.id),
      await onChangeLeadStatus(lead.id, { status: 'CONTACTED' }),
      await onAssignLead(lead.id, { assignedToUserId: outsider.id }),
      await onAddLeadNote(lead.id, 'hijack'),
      await onGetLeadActivity(lead.id),
      await onCreateLeadFollowUp(lead.id, {
        title: 'hijack',
        dueAt: new Date(Date.now() + 60 * 60 * 1000),
      }),
    ]) {
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error).toBe('FORBIDDEN')
    }

    const fresh = await client.lead.findUnique({ where: { id: lead.id } })
    expect(fresh?.status).toBe('NEW')
    expect(fresh?.assignedToUserId).toBeNull()
    expect(await client.leadActivity.count({ where: { leadId: lead.id } })).toBe(0)
    expect(await client.leadFollowUp.count({ where: { leadId: lead.id } })).toBe(0)
  })
})
