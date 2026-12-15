import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { resetEnvCacheForTests } from '@/env'
import { sendMail } from '@/lib/mail'
import { onCompleteOnboarding } from '@/actions/onboarding'
import { onIntegrateDomain, onInviteAgent } from '@/actions/settings'
import { onUpdateAiAgentSettings } from '@/actions/ai-agent'
import { onUpdateFollowUpSettings } from '@/actions/follow-up-settings'
import { onCreateWebhookEndpoint } from '@/actions/webhooks'
import { onSaveWhatsAppConfig } from '@/actions/communications'
import { onAdminListWorkspaces, onAdminSetPlan, onGetBilling, onRequestPlan } from '@/actions/billing'
import { aiRepliesLeft, getPlanNotice, getUsage, getUsageMany } from '@/server/billing'
import { runSalesAgent } from '@/server/agent/run'
import { enrollLeadInNurture } from '@/server/follow-ups/nurture'
import { getSetupSteps } from '@/server/onboarding'
import type { AgentProvider } from '@/server/agent/provider'
import type { PlanTier, SubscriptionStatus } from '@/lib/plans'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, cleanup } from './seed'

const DAY = 86_400_000

function signIn(user: { clerkId: string; email?: string | null }) {
  vi.mocked(currentUser).mockResolvedValue({
    id: user.clerkId,
    primaryEmailAddress: user.email ? { emailAddress: user.email } : null,
  } as never)
}

/** A provider that fails the test if the agent ever reaches the model. */
const unreachable: AgentProvider = {
  name: 'fake',
  model: 'fake-model',
  start() {
    throw new Error('the model must not be called')
  },
}

const workspaceIds: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  resetEnvCacheForTests()
  await cleanup()
  if (workspaceIds.length) {
    // Domains created by the code under test go with their workspace.
    const ids = workspaceIds.splice(0)
    await client.domain.deleteMany({ where: { workspaceId: { in: ids } } })
    await client.workspace.deleteMany({ where: { id: { in: ids } } })
  }
})

/** A signed-in owner who went through onboarding. */
async function onboarded(name = 'Skyline Estates') {
  const user = await seedUser({ fullname: 'Ayesha Malik', email: `${uid()}@example.com` })
  signIn(user)
  const res = await onCompleteOnboarding({ companyName: name, website: `https://www.Skyline-${uid().slice(0, 8)}.com.pk/contact`, timezone: 'Asia/Karachi' })
  if (!res.ok) throw new Error(res.error)
  const domain = await client.domain.findUniqueOrThrow({ where: { id: res.data.domainId } })
  workspaceIds.push(domain.workspaceId)
  return { user, domain, workspaceId: domain.workspaceId }
}

async function setPlan(workspaceId: string, plan: PlanTier, status: SubscriptionStatus = 'ACTIVE', trialEndsAt: Date | null = null) {
  await client.workspace.update({ where: { id: workspaceId }, data: { plan, subscriptionStatus: status, trialEndsAt } })
}

describe('plans, limits and onboarding (real PostgreSQL)', () => {
  it('onboarding creates a trial workspace and a ready website, once', async () => {
    const before = Date.now()
    const { user, domain, workspaceId } = await onboarded()

    const workspace = await client.workspace.findUniqueOrThrow({ where: { id: workspaceId } })
    expect(workspace).toMatchObject({ name: 'Skyline Estates', plan: 'TRIAL', subscriptionStatus: 'TRIALING' })
    expect(workspace.onboardedAt).not.toBeNull()
    expect(workspace.trialEndsAt!.getTime() - before).toBeGreaterThanOrEqual(14 * DAY - 1000)
    expect(workspace.trialEndsAt!.getTime() - before).toBeLessThan(14 * DAY + 60_000)

    expect(domain.name).toMatch(/^skyline-[0-9a-f-]+\.com\.pk$/)
    expect(domain.timezone).toBe('Asia/Karachi')
    expect(domain.allowedOrigins).toEqual([`https://${domain.name}`, `https://www.${domain.name}`])
    await expect(client.workspaceMember.findFirst({ where: { workspaceId, userId: user.id } })).resolves.toMatchObject({ role: 'OWNER' })
    await expect(client.flowStep.count({ where: { domainId: domain.id } })).resolves.toBe(6)

    // Again (double submit, back button): no second website.
    const again = await onCompleteOnboarding({ companyName: 'Other', website: 'other-site.com', timezone: 'Asia/Karachi' })
    expect(again).toMatchObject({ ok: true, data: { domainId: domain.id, created: false } })
    await expect(client.domain.count({ where: { workspaceId } })).resolves.toBe(1)

    // The dashboard's guided setup starts with nothing done but the owner seat.
    const steps = await getSetupSteps(domain.id)
    expect(steps.map((s) => s.key)).toEqual(['widget', 'projects', 'knowledge', 'team', 'ai', 'whatsapp'])
    expect(steps.every((s) => !s.done)).toBe(true)
  })

  it('rejects onboarding input that is not a website or a time zone', async () => {
    const user = await seedUser()
    signIn(user)
    await expect(onCompleteOnboarding({ companyName: 'X Realty', website: 'not a site', timezone: 'Asia/Karachi' })).resolves.toMatchObject({
      ok: false,
      error: 'VALIDATION',
    })
    await expect(onCompleteOnboarding({ companyName: 'X Realty', website: 'x-realty.com', timezone: 'Mars/Olympus' })).resolves.toMatchObject({
      ok: false,
      error: 'VALIDATION',
    })
    await expect(client.domainMember.count({ where: { userId: user.id } })).resolves.toBe(0)
  })

  it('enforces the website limit of the plan', async () => {
    const { workspaceId } = await onboarded()
    await setPlan(workspaceId, 'STARTER')
    const res = await onIntegrateDomain(`second-${uid().slice(0, 8)}.com`, 'icon')
    expect(res).toMatchObject({ ok: false, error: 'PLAN_LIMIT', status: 402 })

    await setPlan(workspaceId, 'GROWTH')
    await expect(onIntegrateDomain(`second-${uid().slice(0, 8)}.com`, 'icon')).resolves.toMatchObject({ ok: true })
  })

  it('counts members and open invites as seats, and holds under concurrent invites', async () => {
    const { domain, workspaceId } = await onboarded()
    await setPlan(workspaceId, 'STARTER') // 3 seats: the owner and 2 more

    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => onInviteAgent(domain.id, `agent${i}-${uid().slice(0, 6)}@example.com`)))
    expect(results.filter((r) => r.ok)).toHaveLength(2)
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.error === 'PLAN_LIMIT')).toBe(true)
    await expect(client.domainInvite.count({ where: { domainId: domain.id } })).resolves.toBe(2)
    await expect(getUsage(workspaceId)).resolves.toMatchObject({ seats: 3, websites: 1 })
  })

  it('pauses paid features when the trial is over, and says so', async () => {
    const { domain, workspaceId } = await onboarded()
    await setPlan(workspaceId, 'TRIAL', 'TRIALING', new Date(Date.now() - DAY))

    await expect(onUpdateAiAgentSettings(domain.id, { enabled: true, monthlyReplyLimit: 100, instructions: '' })).resolves.toMatchObject({
      ok: false,
      error: 'PLAN_FEATURE',
      status: 402,
    })
    // Turning it off is always allowed.
    await expect(onUpdateAiAgentSettings(domain.id, { enabled: false, monthlyReplyLimit: 100, instructions: '' })).resolves.toMatchObject({ ok: true })
    await expect(onInviteAgent(domain.id, `late-${uid().slice(0, 6)}@example.com`)).resolves.toMatchObject({ ok: false, error: 'PLAN_LIMIT' })
    await expect(getPlanNotice(domain.id)).resolves.toEqual({ kind: 'lapsed', cancelled: false })

    // An agent switched on earlier stops answering.
    await client.chatBot.update({ where: { domainId: domain.id }, data: { aiAgentEnabled: true } })
    await expect(aiRepliesLeft(domain.id)).resolves.toBe(0)
    const customer = await seedCustomer({ domainId: domain.id })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    await expect(runSalesAgent({ domainId: domain.id, roomId: room.id, channel: 'WIDGET', provider: unreachable })).resolves.toEqual({
      status: 'unavailable',
      reason: 'limit_reached',
    })

    const billing = await onGetBilling(domain.id)
    expect(billing).toMatchObject({ ok: true, data: { canManage: true, state: { lapsed: true, tier: 'TRIAL' } } })
  })

  it('shares the AI reply allowance across the workspace', async () => {
    const domain = await seedDomain()
    const workspaceId = (await client.domain.findUniqueOrThrow({ where: { id: domain.id } })).workspaceId
    await setPlan(workspaceId, 'STARTER') // 500 replies a month
    await client.chatBot.create({ data: { domainId: domain.id, aiAgentEnabled: true, aiAgentMonthlyReplyLimit: 10_000 } })
    await client.aiUsageEvent.createMany({
      data: Array.from({ length: 500 }, (_, i) => ({
        domainId: domain.id,
        channel: 'WIDGET' as const,
        provider: 'fake',
        model: 'fake-model',
        outcome: i % 2 ? 'replied' : 'handoff',
      })),
    })
    // Previews and failures do not count.
    await client.aiUsageEvent.create({ data: { domainId: domain.id, channel: 'WIDGET', provider: 'fake', model: 'fake-model', outcome: 'preview' } })

    await expect(aiRepliesLeft(domain.id)).resolves.toBe(0)
    const customer = await seedCustomer({ domainId: domain.id })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    await expect(runSalesAgent({ domainId: domain.id, roomId: room.id, channel: 'WIDGET', provider: unreachable })).resolves.toMatchObject({
      reason: 'limit_reached',
    })

    await setPlan(workspaceId, 'GROWTH')
    await expect(aiRepliesLeft(domain.id)).resolves.toBe(2500)
  })

  it('keeps follow-ups and CRM webhooks to the plans that include them', async () => {
    const { domain, workspaceId } = await onboarded()
    await setPlan(workspaceId, 'STARTER')

    await expect(onCreateWebhookEndpoint(domain.id, { url: 'https://crm.example.com/hook', events: ['lead.created'] })).resolves.toMatchObject({
      ok: false,
      error: 'PLAN_FEATURE',
    })
    await expect(
      onUpdateFollowUpSettings(domain.id, { followUpsEnabled: true, followUpDays: [1, 3, 7], visitWhatsAppEnabled: false, dailyDigestEnabled: true })
    ).resolves.toMatchObject({ ok: false, error: 'PLAN_FEATURE' })
    // The internal daily summary is not a paid feature.
    await expect(
      onUpdateFollowUpSettings(domain.id, { followUpsEnabled: false, followUpDays: [1, 3, 7], visitWhatsAppEnabled: false, dailyDigestEnabled: true })
    ).resolves.toMatchObject({ ok: true })

    // Follow-ups switched on under an earlier plan do not enrol new leads.
    await client.chatBot.update({ where: { domainId: domain.id }, data: { followUpsEnabled: true } })
    const customer = await seedCustomer({ domainId: domain.id })
    const leadRoom = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })
    const lead = await client.lead.create({ data: { domainId: domain.id, customerId: customer.id, roomId: leadRoom.id } })
    await enrollLeadInNurture(client as never, lead)
    await expect(client.leadNurture.count({ where: { leadId: lead.id } })).resolves.toBe(0)

    await setPlan(workspaceId, 'GROWTH')
    await enrollLeadInNurture(client as never, lead)
    await expect(client.leadNurture.count({ where: { leadId: lead.id } })).resolves.toBe(1)
  })

  it('limits WhatsApp numbers, but lets an existing number be saved again', async () => {
    const { domain, workspaceId } = await onboarded()
    await setPlan(workspaceId, 'STARTER') // 1 number
    const first = { phoneNumberId: `9${Date.now()}`.slice(0, 15), businessAccountId: '1234567890', accessToken: 'EAAGk2longlivedtesttoken123456' }
    await expect(onSaveWhatsAppConfig(domain.id, first)).resolves.toMatchObject({ ok: true })
    await expect(onSaveWhatsAppConfig(domain.id, first)).resolves.toMatchObject({ ok: true })
    await expect(
      onSaveWhatsAppConfig(domain.id, { ...first, phoneNumberId: `8${Date.now()}`.slice(0, 15) })
    ).resolves.toMatchObject({ ok: false, error: 'PLAN_LIMIT' })
  })

  it('takes upgrade requests from owners and lets platform admins switch the plan', async () => {
    const { user, domain, workspaceId } = await onboarded('Crescent Homes')
    const admin = await seedUser({ email: `boss-${uid().slice(0, 6)}@example.com` })
    vi.stubEnv('PLATFORM_ADMIN_EMAILS', `someone@example.com, ${admin.email!.toUpperCase()}`)
    resetEnvCacheForTests()

    const first = await onRequestPlan(domain.id, { plan: 'STARTER' })
    const second = await onRequestPlan(domain.id, { plan: 'GROWTH', note: 'We pay by bank transfer' })
    expect(first.ok && second.ok).toBe(true)
    const requests = await client.planRequest.findMany({ where: { workspaceId } })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ plan: 'GROWTH', status: 'PENDING', note: 'We pay by bank transfer', requestedByUserId: user.id })
    expect(vi.mocked(sendMail)).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['someone@example.com', admin.email!.toLowerCase()], subject: 'Plan request: Crescent Homes wants Growth' })
    )
    await expect(onRequestPlan(domain.id, { plan: 'TRIAL' as never })).resolves.toMatchObject({ ok: false, error: 'VALIDATION' })

    // Agents can see the plan but not request one.
    const agent = await seedUser()
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    signIn(agent)
    await expect(onRequestPlan(domain.id, { plan: 'AGENCY' })).resolves.toMatchObject({ ok: false, status: 403 })
    await expect(onGetBilling(domain.id)).resolves.toMatchObject({ ok: true, data: { canManage: false } })

    // Only listed admins reach the admin actions.
    await expect(onAdminListWorkspaces()).resolves.toMatchObject({ ok: false, error: 'FORBIDDEN' })
    await expect(onAdminSetPlan(workspaceId, { plan: 'AGENCY', status: 'ACTIVE' })).resolves.toMatchObject({ ok: false, error: 'FORBIDDEN' })

    signIn(admin)
    const list = await onAdminListWorkspaces()
    if (!list.ok) throw new Error(list.error)
    const row = list.data.find((w) => w.id === workspaceId)
    expect(row).toMatchObject({ name: 'Crescent Homes', plan: 'TRIAL', pendingRequest: { plan: 'GROWTH' }, usage: { websites: 1, seats: 1 } })

    const paidUntil = new Date(Date.now() + 30 * DAY)
    await expect(onAdminSetPlan(workspaceId, { plan: 'GROWTH', status: 'ACTIVE', until: paidUntil.toISOString() })).resolves.toMatchObject({ ok: true })
    await expect(client.workspace.findUniqueOrThrow({ where: { id: workspaceId } })).resolves.toMatchObject({
      plan: 'GROWTH',
      subscriptionStatus: 'ACTIVE',
      currentPeriodEnd: paidUntil,
    })
    await expect(client.planRequest.findFirstOrThrow({ where: { workspaceId } })).resolves.toMatchObject({ status: 'DONE' })
  })

  it('counts usage for many workspaces in one query, the same as one by one', async () => {
    const a = await onboarded()
    const b = await seedDomain()
    const bWorkspace = (await client.domain.findUniqueOrThrow({ where: { id: b.id } })).workspaceId
    await onInviteAgent(a.domain.id, `x-${uid().slice(0, 6)}@example.com`)
    await client.aiUsageEvent.create({ data: { domainId: b.id, channel: 'WIDGET', provider: 'fake', model: 'm', outcome: 'replied' } })

    const many = await getUsageMany([a.workspaceId, bWorkspace])
    expect(many.get(a.workspaceId)).toEqual(await getUsage(a.workspaceId))
    expect(many.get(bWorkspace)).toEqual(await getUsage(bWorkspace))
    expect(many.get(bWorkspace)).toMatchObject({ aiReplies: 1, websites: 1 })
  })
})
