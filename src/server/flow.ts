import 'server-only'
import { client } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { FLOW_END } from '@/lib/flow-builder'

export type StepType = 'CHOICE' | 'MULTI_CHOICE' | 'TEXT' | 'NUMBER' | 'EMAIL' | 'PHONE'

export type QualificationField =
  | 'NONE'
  | 'PROJECT'
  | 'PROPERTY_TYPE'
  | 'BUDGET'
  | 'PURPOSE'
  | 'TIMELINE'
  | 'CONTACT_PREFERENCE'

export type FlowStep = {
  id: string
  key: string
  type: StepType
  prompt: string
  options: { label: string; value: string; nextStepKey?: string }[] | null
  required: boolean
  mapsTo: 'NONE' | 'NAME' | 'EMAIL' | 'PHONE'
  qualificationField: QualificationField
}

export type FlowAnswer = string | string[] | number | boolean | null | undefined

export type FlowAdvanceResult = {
  /**
   * `config-changed` means the room points at a step that no longer exists in
   * the active flow. Callers must not restart the questionnaire from step one;
   * they should surface a stable configuration error instead.
   */
  kind: 'step' | 'complete' | 'config-changed'
  /** The step that was just answered (null when no answer was processed). */
  answeredStep: FlowStep | null
  /** The step the visitor should see next (null when complete). */
  nextStep: FlowStep | null
  completed: boolean
  /** Backwards-compatible alias for nextStep. */
  step?: FlowStep
}

function normalizeStep(s: {
  id: string
  key: string
  type: string
  prompt: string
  options: any
  required: boolean
  mapsTo: string
  qualificationField: string
}): FlowStep {
  return {
    id: s.id,
    key: s.key,
    type: s.type as StepType,
    prompt: s.prompt,
    options: Array.isArray(s.options) ? (s.options as { label: string; value: string; nextStepKey?: string }[]) : null,
    required: s.required,
    mapsTo: s.mapsTo as 'NONE' | 'NAME' | 'EMAIL' | 'PHONE',
    qualificationField: s.qualificationField as QualificationField,
  }
}

const squash = (v: string) => v.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

/** The option a typed or tapped answer means: its value, its label, any case, or its number ("2"). */
function matchOption(options: NonNullable<FlowStep['options']>, raw: string) {
  const needle = squash(raw)
  if (!needle) return null
  const exact = options.find((o) => o.value === raw)
  if (exact) return exact
  const byText = options.find((o) => squash(o.value) === needle || squash(o.label) === needle)
  if (byText) return byText
  const n = /^\d{1,2}$/.test(needle) ? Number(needle) : 0
  return n >= 1 && n <= options.length ? options[n - 1] : null
}

/**
 * Turns what the visitor sent into the stored form of the answer: a choice
 * typed in any case, or by its number, becomes that option's value; text is
 * trimmed. Anything that matches no option is returned as sent, so validation
 * still rejects it.
 */
export function resolveFlowAnswer(step: FlowStep, answer: FlowAnswer): FlowAnswer {
  if (answer === undefined || answer === null || typeof answer === 'boolean') return answer
  if (typeof answer === 'number') return answer
  const options = step.options ?? []
  if ((step.type === 'CHOICE' || step.qualificationField === 'PROJECT') && options.length) {
    const one = Array.isArray(answer) ? (answer.length === 1 ? answer[0] : null) : answer
    if (one == null) return answer
    return matchOption(options, one)?.value ?? one.trim()
  }
  if (step.type === 'MULTI_CHOICE' && options.length) {
    const parts = Array.isArray(answer) ? answer : answer.split(',')
    const matched = parts.map((p) => matchOption(options, p))
    return matched.every(Boolean) ? [...new Set(matched.map((o) => o!.value))] : answer
  }
  if (Array.isArray(answer)) return answer
  const text = answer.trim()
  return step.type === 'EMAIL' ? text.toLowerCase() : text
}

/** What to tell the visitor when an answer is not accepted. */
export function flowAnswerHint(step: FlowStep): string {
  switch (step.type) {
    case 'CHOICE':
      return 'Please choose one of the options.'
    case 'MULTI_CHOICE':
      return 'Please choose from the options.'
    case 'EMAIL':
      return 'Please enter a valid email address, like name@example.com.'
    case 'PHONE':
      return 'Please enter a valid phone number, like 0300 1234567.'
    case 'NUMBER':
      return 'Please enter a number.'
    default:
      return 'Please type your answer.'
  }
}

function isValidAnswer(step: FlowStep, answer: FlowAnswer): boolean {
  if (answer === undefined || answer === null) return true // absence handled by required check
  const values = Array.isArray(answer) ? answer : [String(answer)]

  // Project options are generated from the tenant's live, active projects at
  // configuration time. They are NOT persisted as the step's static options,
  // so validate the shape here and let the message route validate the chosen
  // project against the current domain inside the transaction.
  if (step.qualificationField === 'PROJECT') {
    return values.length === 1 && values[0].trim().length > 0
  }

  switch (step.type) {
    case 'CHOICE':
      return values.length === 1 && !!step.options && step.options.some((o) => o.value === values[0])
    case 'MULTI_CHOICE':
      return (
        values.length > 0 &&
        !!step.options &&
        values.every((v) => step.options!.some((o) => o.value === v))
      )
    case 'EMAIL': {
      const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      return values.every((v) => re.test(v))
    }
    case 'PHONE': {
      const re = /^\+?\d[\d\s().-]{6,}\d$/
      return values.every((v) => re.test(v))
    }
    case 'NUMBER': {
      const re = /^-?\d+(\.\d+)?$/
      return values.every((v) => re.test(v))
    }
    case 'TEXT':
      return values.every((v) => v.length > 0)
  }
}

/**
 * Pure flow engine. State source of truth is room.currentStepKey (DB), never the client.
 * Validates the answer against the current step; only returns next step on valid input.
 * Optional steps with no answer are skipped.
 * Runs inside an optional transaction client `tx` for atomicity.
 */
export async function getFlowStepsForTx(
  tx: Prisma.TransactionClient,
  domainId: string
): Promise<FlowStep[]> {
  const steps = await tx.flowStep.findMany({
    where: { domainId, isActive: true },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      key: true,
      type: true,
      prompt: true,
      options: true,
      required: true,
      mapsTo: true,
      qualificationField: true,
    },
  })
  return steps.map(normalizeStep)
}

export async function advanceFlow(
  tx: Prisma.TransactionClient,
  domainId: string,
  currentStepKey: string | null,
  answer?: FlowAnswer,
  preloadedSteps?: FlowStep[]
): Promise<FlowAdvanceResult> {
  const normalized = preloadedSteps ?? (await getFlowStepsForTx(tx, domainId))

  // No current step -> start at the first configured step. An empty flow is
  // already complete.
  if (!currentStepKey) {
    if (normalized.length === 0) {
      return { kind: 'complete', answeredStep: null, nextStep: null, completed: true }
    }
    return { kind: 'step', answeredStep: null, nextStep: normalized[0], completed: false, step: normalized[0] }
  }

  const currentIndex = normalized.findIndex((s) => s.key === currentStepKey)
  if (currentIndex === -1) {
    // The room points at a step that was deleted or deactivated. Do not fall
    // back to the first step: that would silently restart the questionnaire and
    // could overwrite the visitor's answers.
    return { kind: 'config-changed', answeredStep: null, nextStep: null, completed: false }
  }

  const current = normalized[currentIndex]

  // Absence of answer: optional steps are skipped; required steps stay
  if (answer === undefined || answer === null) {
    if (!current.required) {
      const nextKey = normalized[currentIndex + 1]?.key ?? null
      if (!nextKey) {
        return { kind: 'complete', answeredStep: current, nextStep: null, completed: true }
      }
      const nextStep = normalized.find((s: FlowStep) => s.key === nextKey) ?? null
      return { kind: 'step', answeredStep: current, nextStep, completed: false, step: nextStep ?? undefined }
    }
    return { kind: 'step', answeredStep: null, nextStep: current, completed: false, step: current }
  }

  // Validate the provided answer
  if (!isValidAnswer(current, answer)) {
    return { kind: 'step', answeredStep: null, nextStep: current, completed: false, step: current }
  }

  // Determine next step
  let nextKey: string | null = null
  if (current.type === 'CHOICE' && current.options) {
    const matched = current.options.find((o: { value: string }) => o.value === String(answer))
    nextKey = matched?.nextStepKey ?? normalized[currentIndex + 1]?.key ?? null
  } else {
    nextKey = normalized[currentIndex + 1]?.key ?? null
  }

  if (!nextKey || nextKey === FLOW_END) {
    return { kind: 'complete', answeredStep: current, nextStep: null, completed: true }
  }
  const nextStep = normalized.find((s: FlowStep) => s.key === nextKey) ?? null
  if (!nextStep) {
    return { kind: 'complete', answeredStep: current, nextStep: null, completed: true }
  }
  return { kind: 'step', answeredStep: current, nextStep, completed: false, step: nextStep }
}

export async function getFlowSteps(domainId: string): Promise<FlowStep[]> {
  const steps = await client.flowStep.findMany({
    where: { domainId, isActive: true },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      key: true,
      type: true,
      prompt: true,
      options: true,
      required: true,
      mapsTo: true,
      qualificationField: true,
    },
  })
  return steps.map(normalizeStep)
}
