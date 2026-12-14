import { describe, it, expect, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { onGetAiAgentSettings, onUpdateAiAgentSettings } from '@/actions/ai-agent'
import { createSessionToken } from '@/lib/session'
import { POST as message } from '@/app/api/widget/message/route'
import { runSalesAgent, setAgentProviderForTests } from '@/server/agent/run'
import { replyOnWhatsApp } from '@/server/agent/whatsapp'
import type { AgentProvider, AgentSessionInput, ModelTurn, ToolResultInput } from '@/server/agent/provider'
import { uid, seedDomain, seedCustomer, seedRoom, seedProject, seedUser, seedDomainMember, cleanup } from './seed'

type Step = (results: ToolResultInput[] | undefined, input: AgentSessionInput) => Promise<ModelTurn> | ModelTurn

const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 0 }
const say = (text: string): ModelTurn => ({ stop: 'end', text, toolCalls: [], usage, model: 'fake-model' })
const call = (name: string, input: unknown): ModelTurn => ({
  stop: 'tool_use',
  text: '',
  toolCalls: [{ id: `t-${name}`, name, input }],
  usage,
  model: 'fake-model',
})

/** A scripted provider: one step per model call. */
function scripted(steps: Step[]) {
  const seen: { inputs: AgentSessionInput[]; results: Array<ToolResultInput[] | undefined> } = { inputs: [], results: [] }
  const provider: AgentProvider = {
    name: 'fake',
    model: 'fake-model',
    start(input) {
      seen.inputs.push(input)
      let i = 0
      return {
        async next(results) {
          seen.results.push(results)
          const step = steps[i++]
          if (!step) throw new Error('script exhausted')
          return step(results, input)
        },
      }
    },
  }
  return { provider, seen }
}

async function setup(options: { enabled?: boolean; limit?: number; channel?: 'WIDGET' | 'WHATSAPP' } = {}) {
  const domain = await seedDomain({ name: 'Skyline Realty' })
  await client.chatBot.create({
    data: {
      domainId: domain.id,
      aiAgentEnabled: options.enabled ?? true,
      aiAgentMonthlyReplyLimit: options.limit ?? 1000,
      aiAgentInstructions: 'Always mention our weekend site tours.',
    },
  })
  await client.domain.update({ where: { id: domain.id }, data: { availabilityConfigured: true, timezone: 'Asia/Karachi' } })
  const customer = await seedCustomer({ domainId: domain.id })
  const { token, hash } = createSessionToken()
  const room =
    options.channel === 'WHATSAPP'
      ? await client.chatRoom.create({
          data: {
            domainId: domain.id,
            customerId: customer.id,
            channel: 'WHATSAPP',
            externalThreadId: '923001234567',
            status: 'BOT',
          },
        })
      : await seedRoom({
          id: uid(),
          domainId: domain.id,
          customerId: customer.id,
          status: 'BOT',
          sessionTokenHash: hash,
          consentAt: new Date(),
        })
  await client.chatMessage.create({ data: { chatRoomId: room.id, message: 'Welcome! How can I help?', senderType: 'BOT' } })
  await client.chatMessage.create({ data: { chatRoomId: room.id, message: 'DHA mein 2 crore tak apartment chahiye', senderType: 'VISITOR' } })
  return { domain, customer, room, token }
}

const ask = (token: string, content: string) =>
  message(
    new Request('http://localhost/api/widget/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ kind: 'QUESTION', content }),
    })
  )

describe('AI sales agent loop (real PostgreSQL)', () => {
  afterEach(async () => {
    setAgentProviderForTests(undefined)
    vi.restoreAllMocks()
    await cleanup()
  })

  it('runs tools, replies, and meters the usage', async () => {
    const { domain, room } = await setup()
    await seedProject({ domainId: domain.id, name: 'Skyline Heights' })
    const { provider, seen } = scripted([
      () => call('save_lead_details', { propertyType: 'apartment', budget: 'up to PKR 2 crore', project: 'Skyline Heights' }),
      (results) => {
        expect(JSON.parse(results![0].content)).toMatchObject({ saved: true, project: 'Skyline Heights' })
        return say('Ji bilkul! Skyline Heights mein options hain. Aap ka naam kya hai?')
      },
    ])

    const result = await runSalesAgent({ domainId: domain.id, roomId: room.id, channel: 'WIDGET', provider })
    expect(result).toMatchObject({ status: 'replied', effects: ['lead_saved'], toolCalls: 1, handedOff: false })

    // Transcript alternates roles; context carries workspace facts and owner instructions.
    const input = seen.inputs[0]
    expect(input.transcript.map((t) => t.role)).toEqual(['assistant', 'user'])
    expect(input.context).toContain('Company: Skyline Realty')
    expect(input.context).toContain('Asia/Karachi')
    expect(input.context).toContain('weekend site tours')
    expect(input.tools).toHaveLength(6)

    await expect(client.leadQualification.findUniqueOrThrow({ where: { roomId: room.id } })).resolves.toMatchObject({
      propertyType: 'apartment',
    })
    const events = await client.aiUsageEvent.findMany({ where: { domainId: domain.id } })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ outcome: 'replied', inputTokens: 200, outputTokens: 40, cacheReadTokens: 100, toolCalls: 1, model: 'fake-model' })
  })

  it('does nothing when turned off or not configured, and stops at the monthly limit', async () => {
    const off = await setup({ enabled: false })
    const { provider } = scripted([() => say('hi')])
    await expect(runSalesAgent({ domainId: off.domain.id, roomId: off.room.id, channel: 'WIDGET', provider })).resolves.toEqual({
      status: 'unavailable',
      reason: 'disabled',
    })

    const on = await setup({ limit: 1 })
    await expect(runSalesAgent({ domainId: on.domain.id, roomId: on.room.id, channel: 'WIDGET', provider: null })).resolves.toEqual({
      status: 'unavailable',
      reason: 'not_configured',
    })
    await runSalesAgent({ domainId: on.domain.id, roomId: on.room.id, channel: 'WIDGET', provider })
    await expect(
      runSalesAgent({ domainId: on.domain.id, roomId: on.room.id, channel: 'WIDGET', provider: scripted([() => say('again')]).provider })
    ).resolves.toEqual({ status: 'unavailable', reason: 'limit_reached' })
  })

  it('records failures without throwing: refusal, provider error, endless tool calls', async () => {
    const { domain, room } = await setup()
    const refusal = scripted([() => ({ ...say(''), stop: 'refusal' as const })]).provider
    await expect(runSalesAgent({ domainId: domain.id, roomId: room.id, channel: 'WIDGET', provider: refusal })).resolves.toMatchObject({
      status: 'failed',
      reason: 'refusal',
    })
    const broken = scripted([() => Promise.reject(new Error('boom'))]).provider
    await expect(runSalesAgent({ domainId: domain.id, roomId: room.id, channel: 'WIDGET', provider: broken })).resolves.toMatchObject({
      status: 'failed',
      reason: 'error',
    })
    const looping = scripted(Array.from({ length: 10 }, () => () => call('list_projects', {}))).provider
    await expect(runSalesAgent({ domainId: domain.id, roomId: room.id, channel: 'WIDGET', provider: looping })).resolves.toMatchObject({
      status: 'failed',
      reason: 'max_steps',
    })
    const outcomes = (await client.aiUsageEvent.findMany({ where: { domainId: domain.id } })).map((e) => e.outcome).sort()
    expect(outcomes).toEqual(['error', 'error', 'refusal'])
  })

  it('answers in the website chat and hands off to the team', async () => {
    const { room, token } = await setup()
    setAgentProviderForTests(
      scripted([
        () => call('handoff_to_human', { reason: 'Wants a price negotiation' }),
        () => say('Main aap ko hamari sales team se connect kar raha hoon, woh yahin reply karenge.'),
      ]).provider
    )
    const res = await ask(token, 'Discount mil sakta hai?')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.room.status).toBe('WAITING_AGENT')
    expect(body.messages[1]).toMatchObject({ senderType: 'BOT', kind: 'AI_AGENT' })
    expect(body.messages[1].content).toContain('sales team')
    expect((await client.chatRoom.findUniqueOrThrow({ where: { id: room.id } })).status).toBe('WAITING_AGENT')
  })

  it('drops the reply when a person takes over while the agent is thinking', async () => {
    const { room, token } = await setup()
    setAgentProviderForTests(
      scripted([
        async () => {
          await client.chatRoom.update({ where: { id: room.id }, data: { status: 'LIVE' } })
          return say('Too late')
        },
      ]).provider
    )
    const body = await (await ask(token, 'Hello?')).json()
    expect(body.messages).toHaveLength(1)
    expect(await client.chatMessage.count({ where: { chatRoomId: room.id, kind: 'AI_AGENT' } })).toBe(0)
  })

  it('falls back to the knowledge-only answer when the agent is off', async () => {
    const { room, token } = await setup({ enabled: false })
    const body = await (await ask(token, 'Payment plan?')).json()
    expect(body.messages[1]).toMatchObject({ kind: 'AI_ANSWER' })
    expect(await client.aiUsageEvent.count({ where: { roomId: room.id } })).toBe(0)
  })

  it('on WhatsApp, stores the reply and hands the chat to the team when the agent fails', async () => {
    const ok = await setup({ channel: 'WHATSAPP' })
    const outcome = await replyOnWhatsApp(ok.room.id, scripted([() => say('Assalam o Alaikum! Kis area mein dekh rahe hain?')]).provider)
    expect(outcome).toBe('replied')
    const sent = await client.chatMessage.findFirstOrThrow({ where: { chatRoomId: ok.room.id, kind: 'AI_AGENT' } })
    // No WhatsApp number is connected in this test, so the send is marked failed, not left queued.
    expect(sent.deliveryStatus).toBe('FAILED')

    const bad = await setup({ channel: 'WHATSAPP' })
    const failed = await replyOnWhatsApp(bad.room.id, scripted([() => Promise.reject(new Error('down'))]).provider)
    expect(failed).toBe('handed_off')
    expect((await client.chatRoom.findUniqueOrThrow({ where: { id: bad.room.id } })).status).toBe('WAITING_AGENT')

    // Rooms the agent does not own are left alone.
    await expect(replyOnWhatsApp(bad.room.id, scripted([]).provider)).resolves.toBe('skipped')
  })

  it('lets owners configure the agent, members read usage, and agents not edit', async () => {
    const { domain, room } = await setup({ enabled: false })
    const owner = await seedUser({ email: `${uid()}@example.com` })
    const member = await seedUser({ email: `${uid()}@example.com` })
    await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
    await seedDomainMember({ domainId: domain.id, userId: member.id, role: 'AGENT' })

    vi.mocked(currentUser).mockResolvedValue({ id: owner.clerkId } as never)
    const saved = await onUpdateAiAgentSettings(domain.id, { enabled: true, monthlyReplyLimit: 50, instructions: '  Be brief.  ' })
    expect(saved.ok).toBe(true)
    await expect(client.chatBot.findUniqueOrThrow({ where: { domainId: domain.id } })).resolves.toMatchObject({
      aiAgentEnabled: true,
      aiAgentMonthlyReplyLimit: 50,
      aiAgentInstructions: 'Be brief.',
    })

    await runSalesAgent({ domainId: domain.id, roomId: room.id, channel: 'WIDGET', provider: scripted([() => say('Hi')]).provider })

    vi.mocked(currentUser).mockResolvedValue({ id: member.clerkId } as never)
    const read = await onGetAiAgentSettings(domain.id)
    expect(read.ok && read.data).toMatchObject({ enabled: true, monthlyReplyLimit: 50, usage: { replies: 1, inputTokens: 100, outputTokens: 20 } })
    const denied = await onUpdateAiAgentSettings(domain.id, { enabled: false, monthlyReplyLimit: 0, instructions: null })
    expect(denied.ok).toBe(false)
  })
})
