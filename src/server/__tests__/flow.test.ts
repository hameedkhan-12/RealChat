import { describe, it, expect, vi, beforeEach } from 'vitest'
import { advanceFlow, flowAnswerHint, getFlowSteps, resolveFlowAnswer, type FlowStep } from '@/server/flow'
import { client } from '@/lib/prisma'

vi.mock('@/lib/prisma', () => ({
  client: {
    flowStep: { findMany: vi.fn() },
  },
}))

const baseSteps = [
  {
    id: 's1', key: 'step1', type: 'CHOICE' as const, prompt: 'Buy or rent?',
    options: [{ label: 'Buy', value: 'buy', nextStepKey: 'step2' }, { label: 'Rent', value: 'rent' }],
    required: true, mapsTo: 'NONE' as const, isActive: true, domainId: 'd1', position: 1,
  },
  {
    id: 's2', key: 'step2', type: 'TEXT' as const, prompt: 'Budget?', options: null,
    required: true, mapsTo: 'NONE' as const, isActive: true, domainId: 'd1', position: 2,
  },
  {
    id: 's3', key: 'step3', type: 'EMAIL' as const, prompt: 'Email?', options: null,
    required: true, mapsTo: 'EMAIL' as const, isActive: true, domainId: 'd1', position: 3,
  },
]

describe('advanceFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns first step when no current step', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    const result = await advanceFlow(client,'d1', null)
    expect(result.kind).toBe('step')
    expect((result.step as any).key).toBe('step1')
  })

  it('advances to next step on valid answer', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    const result = await advanceFlow(client,'d1', 'step1', 'buy')
    expect(result.kind).toBe('step')
    expect((result.step as any).key).toBe('step2')
  })

  it('branches via nextStepKey', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    // 'rent' has no nextStepKey, so goes to step2 too (next in order)
    const result = await advanceFlow(client,'d1', 'step1', 'rent')
    expect(result.kind).toBe('step')
    expect((result.step as any).key).toBe('step2')
  })

  it('completes when no more steps', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    const result = await advanceFlow(client,'d1', 'step3', 'test@test.com')
    expect(result.kind).toBe('complete')
  })

  it('repeats current step on invalid choice', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    const result = await advanceFlow(client,'d1', 'step1', 'maybe')
    expect(result.kind).toBe('step')
    expect((result.step as any).key).toBe('step1')
  })

  it('validates email format', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    const result = await advanceFlow(client,'d1', 'step3', 'not-an-email')
    expect(result.kind).toBe('step')
    expect((result.step as any).key).toBe('step3')
  })

  it('accepts valid email', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    const result = await advanceFlow(client,'d1', 'step3', 'test@example.com')
    expect(result.kind).toBe('complete')
  })

  it('returns complete when no steps exist', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue([])
    const result = await advanceFlow(client,'d1', null)
    expect(result.kind).toBe('complete')
  })

  it('reports config-changed instead of restarting when the current step is gone', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    const result = await advanceFlow(client, 'd1', 'deleted-step', 'answer')
    expect(result.kind).toBe('config-changed')
    expect(result.answeredStep).toBeNull()
    expect(result.nextStep).toBeNull()
    expect(result.completed).toBe(false)
  })
})

describe('advanceFlow: "End the questions"', () => {
  it('finishes the questions when the picked answer says so', async () => {
    const steps = [{ ...baseSteps[0], options: [{ label: 'Just browsing', value: 'Just browsing', nextStepKey: '__end' }, { label: 'Buy', value: 'Buy' }] }, ...baseSteps.slice(1)]
    vi.mocked(client.flowStep.findMany).mockResolvedValue(steps as any)
    const ended = await advanceFlow(client, 'd1', 'step1', 'Just browsing')
    expect(ended).toMatchObject({ kind: 'complete', completed: true, nextStep: null, answeredStep: expect.objectContaining({ key: 'step1' }) })
    const next = await advanceFlow(client, 'd1', 'step1', 'Buy')
    expect(next.nextStep?.key).toBe('step2')
  })
})

describe('getFlowSteps', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns ordered steps', async () => {
    vi.mocked(client.flowStep.findMany).mockResolvedValue(baseSteps as any)
    const steps = await getFlowSteps('d1')
    expect(steps.length).toBe(3)
    expect((steps[0] as any).key).toBe('step1')
    expect((steps[1] as any).key).toBe('step2')
  })
})

describe('resolveFlowAnswer', () => {
  const step = (patch: Partial<FlowStep>): FlowStep => ({
    id: 'x', key: 'k', type: 'CHOICE', prompt: 'Q?', required: true, mapsTo: 'NONE', qualificationField: 'NONE',
    options: [{ label: 'Apartment', value: 'Apartment' }, { label: 'Shop or office', value: 'shop' }],
    ...patch,
  })

  it('reads a typed choice in any case, spacing or by its number', () => {
    const s = step({})
    expect(resolveFlowAnswer(s, 'apartment')).toBe('Apartment')
    expect(resolveFlowAnswer(s, '  SHOP   or office ')).toBe('shop')
    expect(resolveFlowAnswer(s, 'Shop')).toBe('shop')
    expect(resolveFlowAnswer(s, '2')).toBe('shop')
    expect(resolveFlowAnswer(s, ['apartment'])).toBe('Apartment')
  })

  it('leaves an answer that matches nothing for validation to reject', async () => {
    const s = step({})
    expect(resolveFlowAnswer(s, 'maybe a flat')).toBe('maybe a flat')
    expect(resolveFlowAnswer(s, '9')).toBe('9')
    vi.mocked(client.flowStep.findMany).mockResolvedValue([])
    const r = await advanceFlow(client, 'd1', 'k', resolveFlowAnswer(s, 'maybe'), [s])
    expect(r.answeredStep).toBeNull()
    const ok = await advanceFlow(client, 'd1', 'k', resolveFlowAnswer(s, 'APARTMENT'), [s])
    expect(ok.completed).toBe(true)
  })

  it('matches several choices and trims text', () => {
    expect(resolveFlowAnswer(step({ type: 'MULTI_CHOICE' }), 'apartment, shop or office')).toEqual(['Apartment', 'shop'])
    expect(resolveFlowAnswer(step({ type: 'TEXT', options: null }), '  Ali  ')).toBe('Ali')
    expect(resolveFlowAnswer(step({ type: 'EMAIL', options: null }), ' Ali@Example.com ')).toBe('ali@example.com')
    expect(resolveFlowAnswer(step({ type: 'TEXT', options: null }), null)).toBeNull()
  })

  it('says what to fix for each kind of question', () => {
    expect(flowAnswerHint(step({}))).toMatch(/choose one/)
    expect(flowAnswerHint(step({ type: 'PHONE', options: null }))).toMatch(/phone number/)
    expect(flowAnswerHint(step({ type: 'EMAIL', options: null }))).toMatch(/email/)
  })
})
