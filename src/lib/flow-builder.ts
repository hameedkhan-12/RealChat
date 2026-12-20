/** Shared by the chat-flow builder page, its actions and the flow engine. Client-safe. */

export const FLOW_STEP_TYPES = ['CHOICE', 'MULTI_CHOICE', 'TEXT', 'NUMBER', 'EMAIL', 'PHONE'] as const
export type FlowStepKind = (typeof FLOW_STEP_TYPES)[number]

export const FLOW_TYPE_LABELS: Record<FlowStepKind, string> = {
  CHOICE: 'Pick one',
  MULTI_CHOICE: 'Pick several',
  TEXT: 'Free text',
  NUMBER: 'Number',
  EMAIL: 'Email address',
  PHONE: 'Phone number',
}

/** Where an answer is saved. One list in the editor; split into mapsTo / qualificationField on save. */
export const SAVE_AS = {
  NONE: 'Only in the questionnaire answers',
  NAME: "Buyer's name",
  EMAIL: "Buyer's email",
  PHONE: "Buyer's phone",
  PROJECT: 'Interested project',
  PROPERTY_TYPE: 'Property / unit type',
  BUDGET: 'Budget',
  PURPOSE: 'Purpose (buy, rent, invest)',
  TIMELINE: 'Timeline',
  CONTACT_PREFERENCE: 'Contact preference',
} as const
export type SaveAs = keyof typeof SAVE_AS

const CONTACT_FIELDS = ['NAME', 'EMAIL', 'PHONE'] as const

export function saveAsOf(step: { mapsTo: string; qualificationField: string }): SaveAs {
  if (step.mapsTo !== 'NONE' && step.mapsTo in SAVE_AS) return step.mapsTo as SaveAs
  if (step.qualificationField !== 'NONE' && step.qualificationField in SAVE_AS) return step.qualificationField as SaveAs
  return 'NONE'
}

export function splitSaveAs(saveAs: SaveAs): { mapsTo: 'NONE' | 'NAME' | 'EMAIL' | 'PHONE'; qualificationField: string } {
  return (CONTACT_FIELDS as readonly string[]).includes(saveAs)
    ? { mapsTo: saveAs as 'NAME' | 'EMAIL' | 'PHONE', qualificationField: 'NONE' }
    : { mapsTo: 'NONE', qualificationField: saveAs }
}

/** The answer type a "save as" target needs, when it needs one. */
export function typeForSaveAs(saveAs: SaveAs): FlowStepKind | null {
  if (saveAs === 'EMAIL') return 'EMAIL'
  if (saveAs === 'PHONE') return 'PHONE'
  if (saveAs === 'PROJECT') return 'CHOICE'
  return null
}

/** An option's "then ask" value that finishes the questions. */
export const FLOW_END = '__end'

export const isChoice = (type: string) => type === 'CHOICE' || type === 'MULTI_CHOICE'

/** A stable key from the question text, unique among `taken`. Keys never change after creation. */
export function stepKeyFrom(prompt: string, taken: Iterable<string>): string {
  const base =
    prompt
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .split('_')
      .filter(Boolean)
      .slice(0, 5)
      .join('_')
      .slice(0, 40) || 'question'
  const used = new Set(taken)
  if (!used.has(base) && base !== FLOW_END) return base
  for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`
}

/**
 * The stored value of a choice. The widget shows and sends the value, so it is
 * the label itself; a repeated label gets a number so branching stays exact.
 */
export function optionValueFrom(label: string, taken: Iterable<string>): string {
  const base = label.trim().replace(/\s+/g, ' ').slice(0, 190) || 'Option'
  const used = new Set(taken)
  if (!used.has(base)) return base
  for (let i = 2; ; i++) if (!used.has(`${base} (${i})`)) return `${base} (${i})`
}

export type BuilderOption = { label: string; value: string; nextStepKey?: string }

export type BuilderStep = {
  id: string
  key: string
  position: number
  type: FlowStepKind
  prompt: string
  options: BuilderOption[]
  required: boolean
  mapsTo: string
  qualificationField: string
  isActive: boolean
}

/**
 * Problems the owner should fix, per step id. The engine copes with all of
 * them, but the visitor would not get the flow the owner meant.
 */
export function flowWarnings(steps: BuilderStep[]): Record<string, string[]> {
  const active = steps.filter((s) => s.isActive)
  const order = new Map(active.map((s, i) => [s.key, i]))
  const out: Record<string, string[]> = {}
  const add = (id: string, msg: string) => (out[id] ??= []).push(msg)

  for (const s of active) {
    if (isChoice(s.type) && s.qualificationField !== 'PROJECT' && s.options.length === 0) add(s.id, 'Add at least one answer to pick.')
    if (s.type !== 'CHOICE') continue
    for (const o of s.options) {
      if (!o.nextStepKey || o.nextStepKey === FLOW_END) continue
      const at = order.get(o.nextStepKey)
      if (at === undefined) add(s.id, `"${o.value}" jumps to a question that is off or deleted, so the questions end there.`)
      else if (at <= order.get(s.key)!) add(s.id, `"${o.value}" jumps back to an earlier question.`)
    }
  }
  const saved = new Map<string, string>()
  for (const s of active) {
    const target = saveAsOf(s)
    if (target === 'NONE') continue
    if (saved.has(target)) add(s.id, `"${SAVE_AS[target]}" is also saved by an earlier question; the later answer wins.`)
    else saved.set(target, s.id)
  }
  return out
}
