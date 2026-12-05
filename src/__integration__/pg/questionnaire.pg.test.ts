import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { client } from '@/lib/prisma'
import { hashToken } from '@/lib/session'
import { POST as message } from '@/app/api/widget/message/route'
import { uid, seedDomain, seedCustomer, seedRoom, seedFlowStep, cleanup } from './seed'

vi.mock('@/server/knowledge-retrieval', () => ({
  retrieveKnowledge: vi.fn().mockResolvedValue({ candidates: [], usedKnowledgeIds: [], canAnswer: false }),
}))

type StepSeed = {
  key: string
  position: number
  type: 'CHOICE' | 'MULTI_CHOICE' | 'TEXT' | 'NUMBER' | 'EMAIL' | 'PHONE'
  prompt: string
  options?: unknown
  required?: boolean
  mapsTo?: 'NONE' | 'NAME' | 'EMAIL' | 'PHONE'
  isActive?: boolean
}

const defaultSteps: StepSeed[] = [
  { key: 'step-1', position: 1, type: 'TEXT', prompt: 'What is your name?' },
  { key: 'step-2', position: 2, type: 'EMAIL', prompt: 'What is your email?' },
]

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

async function setupFlow(input?: {
  steps?: StepSeed[]
  currentStepKey?: string | null
  status?: 'BOT' | 'WAITING_AGENT' | 'LIVE' | 'CLOSED'
  consentAt?: Date | null
}) {
  const domain = await seedDomain()
  const customer = await seedCustomer({
    domainId: domain.id,
    name: 'Initial Name',
    email: 'initial@example.com',
  })
  const steps = input?.steps ?? defaultSteps
  for (const step of steps) {
    await seedFlowStep({ domainId: domain.id, ...step })
  }
  const token = `tok-${uid()}`
  const room = await seedRoom({
    id: uid(),
    domainId: domain.id,
    customerId: customer.id,
    status: input?.status ?? 'BOT',
    currentStepKey: input?.currentStepKey === undefined ? (steps[0]?.key ?? null) : input.currentStepKey,
    sessionTokenHash: hashToken(token),
    consentAt: input?.consentAt === undefined ? new Date() : input.consentAt,
    lastActivityAt: new Date(),
  })
  return { domain, customer, room, token, steps }
}

async function responses(roomId: string) {
  return client.customerResponses.findMany({ where: { roomId }, orderBy: { createdAt: 'asc' } })
}

async function prompts(roomId: string) {
  return client.chatMessage.findMany({
    where: { chatRoomId: roomId, kind: 'FLOW_PROMPT' },
    orderBy: { createdAt: 'asc' },
  })
}

describe('questionnaire concurrency and state integrity (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('stores one answer and creates exactly one next-step prompt for a valid answer', async () => {
    const { room, token } = await setupFlow()

    const res = await answer(token, 'step-1', 'Alice')

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      flowCompleted: false,
      currentStep: { key: 'step-2', question: 'What is your email?' },
    })

    const saved = await responses(room.id)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({
      stepKey: 'step-1',
      question: 'What is your name?',
      answered: 'Alice',
    })

    const promptRows = await prompts(room.id)
    expect(promptRows).toHaveLength(1)
    expect(promptRows[0].message).toBe('What is your email?')

    const fresh = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(fresh?.currentStepKey).toBe('step-2')
  })

  it('serializes concurrent duplicate answers: one answer, one prompt, safe responses', async () => {
    const { room, token } = await setupFlow()

    const [a, b] = await Promise.all([
      answer(token, 'step-1', 'Alice'),
      answer(token, 'step-1', 'Alice'),
    ])

    expect([a.status, b.status]).toEqual([200, 200])
    const bodies = await Promise.all([a.json(), b.json()])
    for (const body of bodies) {
      expect(body.ok).toBe(true)
      expect(body.flowCompleted).toBe(false)
      expect(body.currentStep.key).toBe('step-2')
    }

    expect(await responses(room.id)).toHaveLength(1)
    expect(await prompts(room.id)).toHaveLength(1)

    const fresh = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(fresh?.currentStepKey).toBe('step-2')
  })

  it('returns an idempotent response for a sequential replay of the same answer', async () => {
    const { room, token } = await setupFlow()

    const first = await answer(token, 'step-1', 'Alice')
    expect(first.status).toBe(200)

    const replay = await answer(token, 'step-1', 'Alice')
    expect(replay.status).toBe(200)
    await expect(replay.json()).resolves.toMatchObject({
      ok: true,
      flowCompleted: false,
      currentStep: { key: 'step-2' },
      savedAnswer: { stepKey: 'step-1', answer: 'Alice' },
    })

    expect(await responses(room.id)).toHaveLength(1)
    expect(await prompts(room.id)).toHaveLength(1)
  })

  it('accepts exactly one of two concurrent different answers and rejects the other as stale', async () => {
    const { room, token } = await setupFlow({
      steps: [
        {
          key: 'step-1',
          position: 1,
          type: 'CHOICE',
          prompt: 'Pick one',
          options: [
            { label: 'A', value: 'a' },
            { label: 'B', value: 'b' },
          ],
        },
        { key: 'step-2', position: 2, type: 'TEXT', prompt: 'Next question' },
      ],
    })

    const [a, b] = await Promise.all([
      answer(token, 'step-1', 'a'),
      answer(token, 'step-1', 'b'),
    ])

    expect([a.status, b.status].sort()).toEqual([200, 409])
    const winner = a.status === 200 ? a : b
    const loser = a.status === 409 ? a : b
    const winnerBody = await winner.json()
    const loserBody = await loser.json()

    expect(loserBody).toMatchObject({ ok: false, error: 'STALE_SUBMISSION' })
    expect(winnerBody).toMatchObject({ ok: true, currentStep: { key: 'step-2' } })

    const saved = await responses(room.id)
    expect(saved).toHaveLength(1)
    expect(saved[0].stepKey).toBe('step-1')
    expect(saved[0].answered).toBe(String(winnerBody.savedAnswer.answer))
    expect(await prompts(room.id)).toHaveLength(1)

    const fresh = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(fresh?.currentStepKey).toBe('step-2')
  })

  it('rejects a stale answer for a previous step without creating data', async () => {
    const { room, token } = await setupFlow()

    expect((await answer(token, 'step-1', 'Alice')).status).toBe(200)
    const before = await responses(room.id)
    const promptsBefore = await prompts(room.id)

    const stale = await answer(token, 'step-1', 'Bob')

    expect(stale.status).toBe(409)
    await expect(stale.json()).resolves.toMatchObject({ ok: false, error: 'STALE_SUBMISSION' })
    expect(await responses(room.id)).toHaveLength(before.length)
    expect(await prompts(room.id)).toHaveLength(promptsBefore.length)

    const fresh = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(fresh?.currentStepKey).toBe('step-2')
  })

  it('persists the final answer once, completes the flow, and keeps the room in BOT', async () => {
    const { room, token } = await setupFlow({
      steps: [{ key: 'final', position: 1, type: 'TEXT', prompt: 'Anything else?' }],
      currentStepKey: 'final',
    })

    const [a, b] = await Promise.all([
      answer(token, 'final', 'done'),
      answer(token, 'final', 'done'),
    ])

    expect([a.status, b.status]).toEqual([200, 200])
    const bodies = await Promise.all([a.json(), b.json()])
    for (const body of bodies) {
      expect(body.ok).toBe(true)
      expect(body.flowCompleted).toBe(true)
      expect(body.currentStep).toBeNull()
    }

    const saved = await responses(room.id)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ stepKey: 'final', answered: 'done' })
    expect(await prompts(room.id)).toHaveLength(0)

    const fresh = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(fresh?.status).toBe('BOT')
    expect(fresh?.flowCompletedAt).not.toBeNull()
    expect(fresh?.currentStepKey).toBeNull()
  })

  it('maps the answer using the answered step and never overwrites it on a stale retry', async () => {
    const { room, customer, token } = await setupFlow({
      steps: [
        { key: 'name', position: 1, type: 'TEXT', prompt: 'Your name?', mapsTo: 'NAME' },
        { key: 'next', position: 2, type: 'TEXT', prompt: 'Next question' },
      ],
      currentStepKey: 'name',
    })

    const first = await answer(token, 'name', 'Alice')
    expect(first.status).toBe(200)
    let freshCustomer = await client.customer.findUnique({ where: { id: customer.id } })
    expect(freshCustomer?.name).toBe('Alice')

    const stale = await answer(token, 'name', 'Bob')
    expect(stale.status).toBe(409)

    freshCustomer = await client.customer.findUnique({ where: { id: customer.id } })
    expect(freshCustomer?.name).toBe('Alice')

    const saved = await responses(room.id)
    expect(saved).toHaveLength(1)
    expect(saved[0].answered).toBe('Alice')
  })

  it('returns FLOW_CONFIGURATION_CHANGED instead of restarting when the current step is removed', async () => {
    const { room, token } = await setupFlow()

    expect((await answer(token, 'step-1', 'one')).status).toBe(200)
    const before = await responses(room.id)
    const promptsBefore = await prompts(room.id)

    // The company removes the step the conversation is currently on.
    await client.flowStep.updateMany({
      where: { domainId: room.domainId, key: 'step-2' },
      data: { isActive: false },
    })

    const res = await answer(token, 'step-2', 'two')

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: 'FLOW_CONFIGURATION_CHANGED',
    })

    expect(await responses(room.id)).toHaveLength(before.length)
    expect(await prompts(room.id)).toHaveLength(promptsBefore.length)

    const fresh = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(fresh?.currentStepKey).toBe('step-2')
    // Previously saved answer is intact; the questionnaire did not restart.
    expect((await responses(room.id))[0].answered).toBe('one')
  })

  it('rejects cross-domain step keys and leaves both conversations unchanged', async () => {
    const a = await setupFlow({
      steps: [{ key: 'a-step', position: 1, type: 'TEXT', prompt: 'Domain A question' }],
      currentStepKey: 'a-step',
    })
    const b = await setupFlow({
      steps: [{ key: 'b-step', position: 1, type: 'TEXT', prompt: 'Domain B question' }],
      currentStepKey: 'b-step',
    })

    // Room B cannot submit a step key that only exists in domain A.
    const res = await answer(b.token, 'a-step', 'leak')

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: 'STALE_SUBMISSION' })
    expect(await responses(b.room.id)).toHaveLength(0)
    expect(await prompts(b.room.id)).toHaveLength(0)

    const freshB = await client.chatRoom.findUnique({ where: { id: b.room.id } })
    expect(freshB?.currentStepKey).toBe('b-step')

    expect(await responses(a.room.id)).toHaveLength(0)
    const freshA = await client.chatRoom.findUnique({ where: { id: a.room.id } })
    expect(freshA?.currentStepKey).toBe('a-step')
  })

  it('does not advance or mutate the questionnaire for an ordinary QUESTION', async () => {
    const { room, token } = await setupFlow()

    const res = await message(makeReq(token, { kind: 'QUESTION', content: 'Can you help?' }))

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ ok: true })

    const fresh = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(fresh?.currentStepKey).toBe('step-1')
    expect(await responses(room.id)).toHaveLength(0)
  })
})
