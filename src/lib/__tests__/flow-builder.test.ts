import { describe, it, expect } from 'vitest'
import { FLOW_END, flowWarnings, optionValueFrom, saveAsOf, splitSaveAs, stepKeyFrom, typeForSaveAs, type BuilderStep } from '@/lib/flow-builder'

const step = (key: string, patch: Partial<BuilderStep> = {}): BuilderStep => ({
  id: key,
  key,
  position: 1,
  type: 'TEXT',
  prompt: key,
  options: [],
  required: true,
  mapsTo: 'NONE',
  qualificationField: 'NONE',
  isActive: true,
  ...patch,
})

describe('chat flow builder helpers', () => {
  it('makes short, unique keys from the question', () => {
    expect(stepKeyFrom('Are you looking to buy or rent a property?', [])).toBe('are_you_looking_to_buy')
    expect(stepKeyFrom('Budget?', ['budget'])).toBe('budget_2')
    expect(stepKeyFrom('Budget?', ['budget', 'budget_2'])).toBe('budget_3')
    expect(stepKeyFrom('آپ کا بجٹ کیا ہے؟', [])).toBe('question')
  })

  it('stores an answer as its label, numbering repeats', () => {
    expect(optionValueFrom('  5   Marla ', [])).toBe('5 Marla')
    expect(optionValueFrom('Buy', ['Buy'])).toBe('Buy (2)')
  })

  it('maps "save as" to the lead field and back', () => {
    for (const target of ['NAME', 'PHONE', 'BUDGET', 'PROJECT', 'NONE'] as const) {
      expect(saveAsOf(splitSaveAs(target))).toBe(target)
    }
    expect(splitSaveAs('PHONE')).toEqual({ mapsTo: 'PHONE', qualificationField: 'NONE' })
    expect(splitSaveAs('BUDGET')).toEqual({ mapsTo: 'NONE', qualificationField: 'BUDGET' })
    expect(typeForSaveAs('EMAIL')).toBe('EMAIL')
    expect(typeForSaveAs('BUDGET')).toBeNull()
  })

  it('warns about jumps that go nowhere or backwards, empty choices and repeated fields', () => {
    const steps = [
      step('intent', {
        type: 'CHOICE',
        options: [
          { label: 'Rent', value: 'Rent', nextStepKey: 'phone' },
          { label: 'Browse', value: 'Browse', nextStepKey: FLOW_END },
          { label: 'Gone', value: 'Gone', nextStepKey: 'old_question' },
        ],
      }),
      step('budget', { qualificationField: 'BUDGET' }),
      step('phone', { type: 'PHONE', mapsTo: 'PHONE', options: [], qualificationField: 'NONE' }),
      step('again', { type: 'CHOICE', options: [{ label: 'Back', value: 'Back', nextStepKey: 'intent' }] }),
      step('empty', { type: 'MULTI_CHOICE' }),
      step('budget2', { qualificationField: 'BUDGET' }),
      step('project', { type: 'CHOICE', qualificationField: 'PROJECT' }),
      step('off', { isActive: false, type: 'CHOICE' }),
    ]
    const w = flowWarnings(steps)
    expect(w.intent).toEqual(['"Gone" jumps to a question that is off or deleted, so the questions end there.'])
    expect(w.again).toEqual(['"Back" jumps back to an earlier question.'])
    expect(w.empty).toEqual(['Add at least one answer to pick.'])
    expect(w.budget2?.[0]).toMatch(/also saved by an earlier question/)
    expect(w.budget).toBeUndefined()
    expect(w.project).toBeUndefined() // project answers come from the projects list
    expect(w.off).toBeUndefined() // switched-off questions are not asked
  })
})
