import 'server-only'

import type { FlowStep, Prisma } from '@prisma/client'
import type { z } from 'zod'
import { client } from '@/lib/prisma'
import {
  FLOW_END,
  isChoice,
  optionValueFrom,
  splitSaveAs,
  stepKeyFrom,
  typeForSaveAs,
  type BuilderOption,
  type BuilderStep,
  type FlowStepKind,
} from '@/lib/flow-builder'
import type { FlowStepSaveSchema } from '@/lib/validation'

export type FlowStepSave = z.infer<typeof FlowStepSaveSchema>

/** A save the owner can fix; the message is shown to them as is. */
export class FlowBuilderError extends Error {}

function toBuilder(s: FlowStep): BuilderStep {
  const options = Array.isArray(s.options) ? (s.options as unknown as BuilderOption[]) : []
  return {
    id: s.id,
    key: s.key,
    position: s.position,
    type: s.type as FlowStepKind,
    prompt: s.prompt,
    options: options.map((o) => ({ label: String(o.label ?? ''), value: String(o.value ?? ''), ...(o.nextStepKey ? { nextStepKey: String(o.nextStepKey) } : {}) })),
    required: s.required,
    mapsTo: s.mapsTo,
    qualificationField: s.qualificationField,
    isActive: s.isActive,
  }
}

/** Every step, switched off ones included, in the order the widget asks them. */
export async function listBuilderSteps(domainId: string, db: Prisma.TransactionClient = client): Promise<BuilderStep[]> {
  const steps = await db.flowStep.findMany({ where: { domainId }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] })
  return steps.map(toBuilder)
}

/**
 * Create or update one question. New questions go to the end. A question's key
 * never changes, so visitors in the middle of the questions are not cut off
 * and other questions' "then ask" links keep working.
 */
export async function saveFlowStep(domainId: string, stepId: string | null, input: FlowStepSave): Promise<BuilderStep[]> {
  return client.$transaction(async (tx) => {
    const existing = await tx.flowStep.findMany({ where: { domainId }, select: { id: true, key: true, position: true } })
    const current = stepId ? existing.find((s) => s.id === stepId) : null
    if (stepId && !current) throw new FlowBuilderError('That question was deleted. Reload the page.')

    const { mapsTo, qualificationField } = splitSaveAs(input.saveAs)
    const type = typeForSaveAs(input.saveAs) ?? input.type
    const keys = new Set(existing.map((s) => s.key))

    let options: BuilderOption[] = []
    // Project questions list the live, public projects; they keep no options of their own.
    if (isChoice(type) && qualificationField !== 'PROJECT') {
      const values: string[] = []
      for (const o of input.options) {
        const value = optionValueFrom(o.label, values)
        values.push(value)
        const next = type === 'CHOICE' ? o.nextStepKey : undefined
        if (next && next !== FLOW_END && (!keys.has(next) || next === current?.key)) {
          throw new FlowBuilderError(`"${o.label}" points to a question that no longer exists. Pick another.`)
        }
        options.push({ label: o.label, value, ...(next ? { nextStepKey: next } : {}) })
      }
      if (options.length === 0) throw new FlowBuilderError('Add at least one answer for the visitor to pick.')
    }

    const data = {
      type,
      prompt: input.prompt,
      options: options as unknown as Prisma.InputJsonValue,
      required: input.required,
      mapsTo,
      qualificationField: qualificationField as FlowStep['qualificationField'],
      isActive: input.isActive,
    }
    if (current) {
      await tx.flowStep.update({ where: { id: current.id }, data })
    } else {
      const position = existing.reduce((max, s) => Math.max(max, s.position), 0) + 1
      await tx.flowStep.create({ data: { ...data, domainId, position, key: stepKeyFrom(input.prompt, keys) } })
    }
    return listBuilderSteps(domainId, tx)
  })
}

/** Put the questions in this order. `ids` must be exactly the website's questions. */
export async function reorderFlowSteps(domainId: string, ids: string[]): Promise<BuilderStep[]> {
  return client.$transaction(async (tx) => {
    const existing = await tx.flowStep.findMany({ where: { domainId }, select: { id: true } })
    const known = new Set(existing.map((s) => s.id))
    if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
      throw new FlowBuilderError('The questions changed in another tab. Reload the page.')
    }
    await Promise.all(ids.map((id, i) => tx.flowStep.update({ where: { id }, data: { position: i + 1 } })))
    return listBuilderSteps(domainId, tx)
  })
}

/** Delete a question and drop any "then ask" link that pointed to it. */
export async function deleteFlowStep(domainId: string, stepId: string): Promise<BuilderStep[]> {
  return client.$transaction(async (tx) => {
    const step = await tx.flowStep.findFirst({ where: { id: stepId, domainId }, select: { id: true, key: true } })
    if (!step) throw new FlowBuilderError('That question was already deleted.')
    await tx.flowStep.delete({ where: { id: step.id } })
    const rest = await listBuilderSteps(domainId, tx)
    const touched = rest.filter((s) => s.options.some((o) => o.nextStepKey === step.key))
    await Promise.all(
      touched.map((s) =>
        tx.flowStep.update({
          where: { id: s.id },
          data: { options: s.options.map(({ nextStepKey, ...o }) => (nextStepKey === step.key ? o : { ...o, nextStepKey })) as unknown as Prisma.InputJsonValue },
        }),
      ),
    )
    // Close the gap so positions stay 1..n.
    await Promise.all(rest.map((s, i) => (s.position === i + 1 ? null : tx.flowStep.update({ where: { id: s.id }, data: { position: i + 1 } }))))
    return listBuilderSteps(domainId, tx)
  })
}
