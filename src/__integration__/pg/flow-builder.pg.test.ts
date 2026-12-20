import { describe, it, expect, afterEach } from 'vitest'
import { client } from '@/lib/prisma'
import { FLOW_END } from '@/lib/flow-builder'
import { FlowBuilderError, deleteFlowStep, listBuilderSteps, reorderFlowSteps, saveFlowStep, type FlowStepSave } from '@/server/flow-builder'
import { seedDomain, cleanup } from './seed'

const q = (prompt: string, patch: Partial<FlowStepSave> = {}): FlowStepSave => ({
  prompt,
  type: 'TEXT',
  options: [],
  required: true,
  saveAs: 'NONE',
  isActive: true,
  ...patch,
})

describe('chat flow builder (real PostgreSQL)', () => {
  afterEach(cleanup)

  it('adds questions at the end, keeps keys stable and reorders them', async () => {
    const domain = await seedDomain()
    await saveFlowStep(domain.id, null, q('Are you looking to buy or rent?', { type: 'CHOICE', options: [{ label: 'Buy' }, { label: ' Rent ' }, { label: 'Buy' }] }))
    await saveFlowStep(domain.id, null, q('Your budget?', { saveAs: 'BUDGET' }))
    let steps = await saveFlowStep(domain.id, null, q('Your phone number?', { saveAs: 'PHONE' }))

    expect(steps.map((s) => [s.position, s.key])).toEqual([
      [1, 'are_you_looking_to_buy'],
      [2, 'your_budget'],
      [3, 'your_phone_number'],
    ])
    // The widget shows and sends the value, so it is the label.
    expect(steps[0]!.options.map((o) => o.value)).toEqual(['Buy', 'Rent', 'Buy (2)'])
    // "Save as" decides the field and, for contact details, the answer type.
    expect(steps[1]).toMatchObject({ qualificationField: 'BUDGET', mapsTo: 'NONE' })
    expect(steps[2]).toMatchObject({ type: 'PHONE', mapsTo: 'PHONE' })

    // Editing the text never changes the key.
    steps = await saveFlowStep(domain.id, steps[1]!.id, q('What budget do you have in mind?', { saveAs: 'BUDGET' }))
    expect(steps[1]).toMatchObject({ key: 'your_budget', prompt: 'What budget do you have in mind?' })

    steps = await reorderFlowSteps(domain.id, [steps[2]!.id, steps[0]!.id, steps[1]!.id])
    expect(steps.map((s) => [s.position, s.key])).toEqual([
      [1, 'your_phone_number'],
      [2, 'are_you_looking_to_buy'],
      [3, 'your_budget'],
    ])
  })

  it('checks "then ask" links and removes them when a question is deleted', async () => {
    const domain = await seedDomain()
    await saveFlowStep(domain.id, null, q('Buy or rent?', { type: 'CHOICE', options: [{ label: 'Buy' }] }))
    let steps = await saveFlowStep(domain.id, null, q('Phone?', { saveAs: 'PHONE' }))
    const [intent, phone] = steps

    await expect(
      saveFlowStep(domain.id, intent!.id, q('Buy or rent?', { type: 'CHOICE', options: [{ label: 'Buy', nextStepKey: 'nope' }] })),
    ).rejects.toBeInstanceOf(FlowBuilderError)
    await expect(
      saveFlowStep(domain.id, intent!.id, q('Buy or rent?', { type: 'CHOICE', options: [{ label: 'Buy', nextStepKey: intent!.key }] })),
    ).rejects.toThrow(/no longer exists/)
    await expect(saveFlowStep(domain.id, intent!.id, q('Buy or rent?', { type: 'CHOICE', options: [] }))).rejects.toThrow(/at least one answer/)

    steps = await saveFlowStep(
      domain.id,
      intent!.id,
      q('Buy or rent?', { type: 'CHOICE', options: [{ label: 'Rent', nextStepKey: phone!.key }, { label: 'Browsing', nextStepKey: FLOW_END }] }),
    )
    expect(steps[0]!.options).toEqual([
      { label: 'Rent', value: 'Rent', nextStepKey: phone!.key },
      { label: 'Browsing', value: 'Browsing', nextStepKey: FLOW_END },
    ])

    steps = await deleteFlowStep(domain.id, phone!.id)
    expect(steps).toHaveLength(1)
    expect(steps[0]!.options).toEqual([
      { label: 'Rent', value: 'Rent' },
      { label: 'Browsing', value: 'Browsing', nextStepKey: FLOW_END },
    ])
  })

  it('closes gaps on delete, lists switched-off questions and stays inside one website', async () => {
    const domain = await seedDomain()
    const other = await seedDomain()
    for (const p of ['One?', 'Two?', 'Three?']) await saveFlowStep(domain.id, null, q(p))
    const [foreign] = await saveFlowStep(other.id, null, q('Elsewhere?'))
    let steps = await listBuilderSteps(domain.id)

    steps = await saveFlowStep(domain.id, steps[2]!.id, q('Three?', { isActive: false }))
    expect(steps.map((s) => s.isActive)).toEqual([true, true, false])

    steps = await deleteFlowStep(domain.id, steps[0]!.id)
    expect(steps.map((s) => [s.position, s.prompt])).toEqual([
      [1, 'Two?'],
      [2, 'Three?'],
    ])

    await expect(saveFlowStep(domain.id, foreign!.id, q('Hijack?'))).rejects.toBeInstanceOf(FlowBuilderError)
    await expect(deleteFlowStep(domain.id, foreign!.id)).rejects.toBeInstanceOf(FlowBuilderError)
    await expect(reorderFlowSteps(domain.id, [foreign!.id, ...steps.map((s) => s.id)])).rejects.toBeInstanceOf(FlowBuilderError)
    expect(await client.flowStep.findUnique({ where: { id: foreign!.id }, select: { prompt: true, position: true } })).toEqual({ prompt: 'Elsewhere?', position: 1 })
  })
})
