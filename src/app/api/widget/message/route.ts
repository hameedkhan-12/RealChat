import { NextResponse } from 'next/server'
import { client } from '@/lib/prisma'
import { handle, readJson, assertSameOrigin, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireWidgetSession } from '@/lib/widget-auth'
import { MessageBody } from '@/lib/validation'
import { logger } from '@/lib/logger'
import { advanceFlow, flowAnswerHint, getFlowStepsForTx, resolveFlowAnswer, type FlowAnswer, type FlowStep } from '@/server/flow'
import { generateGroundedAnswer } from '@/server/ai-answer'
import { retrieveKnowledge } from '@/server/knowledge-retrieval'
import { findActiveProjectByAnswer } from '@/server/projects'
import { ensureLeadForRoom } from '@/server/leads'
import { publishMessageCreated } from '@/server/conversation-ownership'
import { runSalesAgent } from '@/server/agent/run'
import type { Prisma } from '@prisma/client'

export const POST = handle(async (req: Request): Promise<Response> => {
  assertSameOrigin(req)
  const ip = getClientIp(req)
  const rl = await rateLimit(`msg:ip:${ip}`, 60, 60, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const { room } = await requireWidgetSession(req)
  const sessionRl = await rateLimit(`msg:room:${room.id}`, 60, 60, true)
  if (!sessionRl.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, MessageBody, 16_384)

  switch (input.kind) {
    case 'CONSENT': {
      if (!input.accepted) throw new HttpError(403, 'CONSENT_REQUIRED')
      await client.chatRoom.update({
        where: { id: room.id },
        data: { consentAt: new Date() },
      })
      if (room.customer) {
        await client.customer.update({
          where: { id: room.customer.id },
          data: { consentAt: new Date() },
        })
      }
      // With the start menu on, the visitor chooses first: guided questions,
      // a booking or a person. The questionnaire starts on START_FLOW.
      if (room.domain.chatBot?.startMenuEnabled !== false && !room.currentStepKey && !room.flowCompletedAt) {
        return NextResponse.json({
          ok: true,
          room: { status: room.status },
          messages: [],
          currentStep: null,
          flowCompleted: false,
          startMenu: true,
        })
      }
      return await startFlow(room)
    }

    case 'START_FLOW': {
      if (!room.consentAt) throw new HttpError(403, 'CONSENT_REQUIRED')
      if (room.status !== 'BOT') throw new HttpError(409, 'ROOM_NOT_BOT')
      if (room.flowCompletedAt) throw new HttpError(409, 'FLOW_ALREADY_COMPLETED')
      // A repeated tap while the first step is showing returns that step
      // without a second prompt.
      if (room.currentStepKey) {
        const steps = await getFlowStepsForTx(client, room.domainId)
        const current = steps.find((s) => s.key === room.currentStepKey) ?? null
        if (!current) throw new HttpError(409, 'FLOW_CONFIGURATION_CHANGED')
        return NextResponse.json({
          ok: true,
          room: { status: room.status },
          messages: [],
          currentStep: toStepPayload(current),
          flowCompleted: false,
        })
      }
      return await startFlow(room)
    }

    case 'FLOW_ANSWER': {
      // A missing/empty stepKey is never acceptable; the server owns the step.
      const stepKey = (input.stepKey ?? '').trim()
      if (!stepKey) throw new HttpError(400, 'MISSING_STEP_KEY')

      const result = await client
        .$transaction(async (tx): Promise<FlowAnswerResult> => {
          // Lock the conversation row before reading any authoritative state.
          // Every concurrent FLOW_ANSWER for this room now serializes here, so
          // only the first request can advance the current step.
          const locked = await tx.$queryRaw<
            Array<{
              id: string
              currentStepKey: string | null
              projectId: string | null
              status: 'BOT' | 'WAITING_AGENT' | 'LIVE' | 'CLOSED'
              customerId: string
              consentAt: Date | null
              flowCompletedAt: Date | null
            }>
          >`
            SELECT "id", "currentStepKey", "projectId", "status", "customerId", "consentAt", "flowCompletedAt"
            FROM "ChatRoom"
            WHERE "id" = ${room.id}::uuid
              AND "domainId" = ${room.domainId}::uuid
            FOR UPDATE
          `
          const lockedRoom = locked[0]
          if (!lockedRoom) throw new HttpError(404, 'ROOM_NOT_FOUND')

          // Re-read ownership/consent after the lock. The pre-transaction room
          // object may be stale.
          if (lockedRoom.status !== 'BOT') throw new HttpError(403, 'NOT_IN_BOT_MODE')
          if (!lockedRoom.consentAt) throw new HttpError(403, 'CONSENT_REQUIRED')

          // The answer in its stored form: "apartment", "Apartment " and "1"
          // all mean the option Apartment. Compared and saved in this form.
          const steps = await getFlowStepsForTx(tx, room.domainId)
          const stepDef = steps.find((s) => s.key === stepKey) ?? null
          const answer = stepDef ? resolveFlowAnswer(stepDef, input.answer as FlowAnswer) : (input.answer as FlowAnswer)
          const normalizedAnswer = normalizeFlowAnswer(answer)

          // Idempotency: the answer uniqueness constraint is (roomId, stepKey).
          // A replay of the same answer must not advance the flow again.
          const existing = await tx.customerResponses.findUnique({
            where: { roomId_stepKey: { roomId: room.id, stepKey } },
            select: { stepKey: true, answered: true },
          })

          if (existing) {
            if (existing.answered !== normalizedAnswer) {
              // The step was already accepted with a different answer. Never
              // overwrite the accepted answer.
              throw new HttpError(409, 'STALE_SUBMISSION')
            }

            const currentStep = lockedRoom.currentStepKey
              ? (steps.find((s) => s.key === lockedRoom.currentStepKey) ?? null)
              : null

            if (lockedRoom.currentStepKey && !currentStep) {
              logFlowConfigurationChanged(room, lockedRoom.currentStepKey, steps.length, 'duplicate')
              throw new HttpError(409, 'FLOW_CONFIGURATION_CHANGED')
            }

            return {
              kind: 'duplicate',
              step: toStepPayload(currentStep),
              savedAnswer: { stepKey, answer: existing.answered },
              flowCompleted: lockedRoom.flowCompletedAt != null,
              roomStatus: lockedRoom.status,
              botMessageId: null,
            }
          }

          if (!lockedRoom.currentStepKey) throw new HttpError(400, 'NO_ACTIVE_STEP')

          const currentStep = steps.find((s) => s.key === lockedRoom.currentStepKey) ?? null
          if (!currentStep) {
            logFlowConfigurationChanged(room, lockedRoom.currentStepKey, steps.length, 'answer')
            throw new HttpError(409, 'FLOW_CONFIGURATION_CHANGED')
          }

          // The submitted step must be the authoritative current step.
          if (stepKey !== lockedRoom.currentStepKey) {
            throw new HttpError(409, 'STALE_SUBMISSION')
          }

          const flowResult = await advanceFlow(
            tx,
            room.domainId,
            lockedRoom.currentStepKey,
            answer,
            steps
          )

          if (flowResult.kind === 'config-changed') {
            logFlowConfigurationChanged(room, lockedRoom.currentStepKey, steps.length, 'advance')
            throw new HttpError(409, 'FLOW_CONFIGURATION_CHANGED')
          }

          // Invalid/missing required answer: do not persist, do not advance.
          if (!flowResult.answeredStep) {
            return {
              kind: 'invalid',
              step: toStepPayload(flowResult.nextStep),
              hint: flowAnswerHint(currentStep),
              savedAnswer: null,
              flowCompleted: false,
              roomStatus: lockedRoom.status,
              botMessageId: null,
            }
          }

          const answeredStep = flowResult.answeredStep

          // A project step is dynamic (its options are generated from the
          // tenant's live projects), so the definitive check happens here,
          // inside the locked transaction, against the CURRENT domain. An
          // unknown, archived, unpublished or cross-tenant project is rejected
          // before any answer is persisted.
          let selectedProjectId: string | null = null
          if (answeredStep.qualificationField === 'PROJECT' && answer != null) {
            const projectAnswer = Array.isArray(answer) ? String(answer[0] ?? '') : String(answer)
            const project = await findActiveProjectByAnswer(room.domainId, projectAnswer, tx)
            // An answer that is one of the question's own options but not a
            // project ("Not sure yet") is fine: it just links no project.
            const isOwnOption = (answeredStep.options ?? []).some((o) => o.value === projectAnswer)
            if (!project && !isOwnOption) throw new HttpError(422, 'PROJECT_UNAVAILABLE')
            selectedProjectId = project?.id ?? null
          }

          // Persist the answer against the step that was actually answered.
          // The row lock + existing check above guarantee one insert.
          await tx.customerResponses.create({
            data: {
              roomId: room.id,
              customerId: lockedRoom.customerId,
              stepKey,
              question: answeredStep.prompt,
              answered: normalizedAnswer,
            },
          })

          // Apply mapsTo from the ANSWERED step, never the next step.
          if (answeredStep.mapsTo !== 'NONE' && answer != null) {
            const val = normalizedAnswer as string
            const updateData: Record<string, string> = {}
            if (answeredStep.mapsTo === 'NAME') updateData.name = val
            if (answeredStep.mapsTo === 'EMAIL') updateData.email = val
            if (answeredStep.mapsTo === 'PHONE') updateData.phone = val
            await tx.customer.update({ where: { id: lockedRoom.customerId }, data: updateData })
          }

          // Project and qualification answers also project into the structured
          // LeadQualification row. This never touches CustomerResponses, so the
          // original questionnaire history stays immutable and distinguishable
          // from later agent edits.
          const qualificationColumn = qualificationColumnFor(answeredStep.qualificationField)
          if (qualificationColumn && answer != null && normalizedAnswer) {
            const fieldValue = { [qualificationColumn]: normalizedAnswer }
            await tx.leadQualification.upsert({
              where: { roomId: room.id },
              create: { roomId: room.id, domainId: room.domainId, ...fieldValue },
              update: fieldValue,
            })
          }

          if (!flowResult.completed) {
            const nextStep = flowResult.nextStep
            if (!nextStep) {
              // Defensive: a non-complete result without a next step means the
              // configuration changed between validation and advancement.
              logFlowConfigurationChanged(room, lockedRoom.currentStepKey, steps.length, 'missing-next')
              throw new HttpError(409, 'FLOW_CONFIGURATION_CHANGED')
            }

            await tx.chatRoom.update({
              where: { id: room.id },
              data: {
                currentStepKey: nextStep.key,
                lastActivityAt: new Date(),
                ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
              },
            })

            // Capture a sales lead as soon as contact information and project
            // association are known. Idempotent per conversation.
            await ensureLeadForRoom(tx, room.id)

            const botMsg = await tx.chatMessage.create({
              data: {
                chatRoomId: room.id,
                message: nextStep.prompt,
                senderType: 'BOT',
                kind: 'FLOW_PROMPT',
              },
            })

            return {
              kind: 'step',
              step: toStepPayload(nextStep),
              savedAnswer: { stepKey, answer },
              flowCompleted: false,
              roomStatus: lockedRoom.status,
              botMessageId: botMsg.id,
            }
          }

          // Final answer: persist completion only after the answer and mapping
          // above have been written in this same transaction. The room stays in
          // BOT; questionnaire completion is not a conversation close.
          await tx.chatRoom.update({
            where: { id: room.id },
            data: {
              flowCompletedAt: new Date(),
              currentStepKey: null,
              lastActivityAt: new Date(),
              ...(selectedProjectId ? { projectId: selectedProjectId } : {}),
            },
          })

          await ensureLeadForRoom(tx, room.id)

          // A completed qualification with a selected project is qualified;
          // otherwise leave the row at NEW (or preserve an existing status).
          if (selectedProjectId ?? lockedRoom.projectId) {
            await tx.leadQualification.upsert({
              where: { roomId: room.id },
              create: { roomId: room.id, domainId: room.domainId, status: 'QUALIFIED' },
              update: { status: 'QUALIFIED' },
            })
          }

          return {
            kind: 'complete',
            step: null,
            savedAnswer: { stepKey, answer },
            flowCompleted: true,
            roomStatus: lockedRoom.status,
            botMessageId: null,
          }
        })
        .catch((error: unknown) => {
          // A uniqueness conflict can only happen if another writer bypassed the
          // row lock. The transaction has rolled back; return a safe conflict
          // instead of a raw database error.
          if (isUniqueConstraintError(error)) {
            logger.warn('flow answer uniqueness conflict', {
              domainId: room.domainId,
              roomId: room.id,
              stepKey,
            })
            throw new HttpError(409, 'STALE_SUBMISSION')
          }
          throw error
        })

      if (result.kind === 'invalid') {
        return NextResponse.json({
          ok: true,
          flowCompleted: false,
          invalid: true,
          hint: result.hint,
          currentStep: result.step ?? undefined,
          room: { status: result.roomStatus },
          messages: [],
        })
      }

      if (result.kind === 'step') {
        // Publish only after the transaction has committed.
        if (result.botMessageId) {
          await publishMessageCreated(room.id, result.botMessageId, room.domainId)
        }
        const messages = result.botMessageId
          ? [
              {
                id: result.botMessageId,
                senderType: 'BOT' as const,
                kind: 'FLOW_PROMPT',
                content: result.step?.question ?? '',
              },
            ]
          : []
        return NextResponse.json({
          ok: true,
          flowCompleted: false,
          currentStep: result.step ?? undefined,
          savedAnswer: result.savedAnswer,
          room: { status: result.roomStatus },
          messages,
        })
      }

      if (result.kind === 'duplicate') {
        const actions = result.flowCompleted ? await getCompletionActions(room.domainId) : undefined
        return NextResponse.json({
          ok: true,
          flowCompleted: result.flowCompleted,
          currentStep: result.step ?? null,
          savedAnswer: result.savedAnswer,
          room: { status: result.roomStatus },
          messages: [],
          ...(actions ? { actions } : {}),
        })
      }

      const actions = await getCompletionActions(room.domainId)
      return NextResponse.json({
        ok: true,
        flowCompleted: true,
        currentStep: null,
        savedAnswer: result.savedAnswer,
        room: { status: result.roomStatus },
        messages: [],
        actions,
      })
    }

    case 'QUESTION': {
      if (room.status === 'CLOSED') throw new HttpError(409, 'ROOM_CLOSED')
      if (!room.consentAt) throw new HttpError(403, 'CONSENT_REQUIRED')

      // Save visitor question / live-chat message
      const visitorMsg = await client.chatMessage.create({
        data: { chatRoomId: room.id, message: input.content, senderType: 'VISITOR' },
      })
      await client.chatRoom.update({ where: { id: room.id }, data: { lastActivityAt: new Date() } })
      await publishMessageCreated(room.id, visitorMsg.id, room.domainId)

      // When an agent has taken over or been requested, deliver directly without AI reply
      if (room.status !== 'BOT') {
        return NextResponse.json({
          ok: true,
          room: { status: room.status },
          messages: [{ id: visitorMsg.id, senderType: 'VISITOR', content: input.content }],
          currentStep: null,
          flowCompleted: false,
        })
      }

      const reply = await widgetAiReply(room, input.content, input.locale || 'en')

      // Atomically claim the room for AI response and persist the AI message in one
      // transaction. The UPDATE takes a row lock on the chatRoom, so a concurrent
      // takeover either happens before (claim count 0 -> discard) or blocks until we
      // commit (then fails because status is no longer WAITING_AGENT). This prevents
      // a stale AI response from being saved after a human has taken ownership.
      let aiMsg: { id: string } | null = null
      try {
        aiMsg = await client.$transaction(async (tx) => {
          const claim = await tx.chatRoom.updateMany({
            where: { id: room.id, status: { in: reply.ownedStatuses } },
            data: { lastActivityAt: new Date() },
          })
          if (claim.count === 0) {
            // No longer BOT (agent took over or room closed): roll back and discard.
            const err = new Error('AI_NO_LONGER_OWNS_CONVERSATION')
            ;(err as any).aiDiscard = true
            throw err
          }
          return tx.chatMessage.create({
            data: {
              chatRoomId: room.id,
              message: reply.text,
              senderType: 'BOT',
              kind: reply.kind,
              metadata: reply.metadata,
            },
            select: { id: true },
          })
        })
      } catch (e) {
        if ((e as any)?.aiDiscard) {
          const freshRoom = await client.chatRoom.findUnique({
            where: { id: room.id },
            select: { status: true },
          })
          return NextResponse.json({
            ok: true,
            room: { status: freshRoom?.status ?? room.status },
            messages: [{ id: visitorMsg.id, senderType: 'VISITOR', content: input.content }],
            currentStep: null,
            flowCompleted: false,
          })
        }
        throw e
      }
      // Publish only after the AI message has been committed.
      await publishMessageCreated(room.id, aiMsg!.id, room.domainId)

      return NextResponse.json({
        ok: true,
        room: { status: reply.roomStatus },
        messages: [
          { id: visitorMsg.id, senderType: 'VISITOR', content: input.content },
          { id: aiMsg.id, senderType: 'BOT', kind: reply.kind, content: reply.text },
        ],
        currentStep: null,
        flowCompleted: false,
      })
    }
  }

  throw new HttpError(400, 'VALIDATION', { issues: [{ path: ['kind'], message: 'Unknown message kind' }] })
})

type WidgetAiReply = {
  text: string
  kind: 'AI_AGENT' | 'AI_ANSWER'
  metadata: Prisma.InputJsonObject
  /** Room statuses in which the reply may still be posted. */
  ownedStatuses: Array<'BOT' | 'WAITING_AGENT'>
  roomStatus: 'BOT' | 'WAITING_AGENT'
}

const AGENT_HANDOFF_FALLBACK = 'A member of our team will reply here shortly.'

/**
 * The AI sales agent when the workspace turned it on (multi-turn, tools),
 * otherwise the knowledge-only answer. An agent that handed the chat to a
 * person may still post its closing message while the room waits for them.
 */
async function widgetAiReply(
  room: { id: string; domainId: string; projectId: string | null },
  question: string,
  locale: string
): Promise<WidgetAiReply> {
  const agent = await runSalesAgent({ domainId: room.domainId, roomId: room.id, channel: 'WIDGET' })
  if (agent.status === 'replied' || (agent.status === 'failed' && agent.handedOff)) {
    const handedOff = agent.handedOff
    return {
      text: agent.status === 'replied' ? agent.reply : AGENT_HANDOFF_FALLBACK,
      kind: 'AI_AGENT',
      metadata:
        agent.status === 'replied'
          ? { effects: agent.effects, model: agent.model, toolCalls: agent.toolCalls }
          : { failed: agent.reason },
      ownedStatuses: handedOff ? ['WAITING_AGENT'] : ['BOT'],
      roomStatus: handedOff ? 'WAITING_AGENT' : 'BOT',
    }
  }

  // The selected project (if any) must still be active/public in this
  // domain. An archived project resolves to null here, so its knowledge can
  // never leak after archiving.
  const project = room.projectId
    ? await client.realEstateProject.findFirst({
        where: { id: room.projectId, domainId: room.domainId, status: 'ACTIVE', isPublic: true },
        select: { id: true, name: true },
      })
    : null

  // Retrieve active knowledge for this domain and selected project, ranked
  // by keyword relevance. General company knowledge is always included.
  const retrieval = await retrieveKnowledge({ domainId: room.domainId, question, projectId: project?.id ?? null })

  // Generate grounded AI answer using only retrieved knowledge
  const aiResult = await generateGroundedAnswer({
    question,
    knowledge: retrieval.candidates,
    locale,
    projectName: project?.name ?? null,
  })
  return {
    text: aiResult.answer,
    kind: 'AI_ANSWER',
    metadata: {
      knowledgeIds: aiResult.usedKnowledgeIds,
      escalate: aiResult.canAnswer ? false : true,
      abstainReason: aiResult.abstainReason,
    },
    ownedStatuses: ['BOT'],
    roomStatus: 'BOT',
  }
}

type FlowStepPayload = {
  key: string
  question: string
  type: string
  required: boolean
  options: string[]
} | null

type FlowAnswerResult =
  | {
      kind: 'step'
      step: FlowStepPayload
      savedAnswer: { stepKey: string; answer: unknown }
      flowCompleted: false
      roomStatus: string
      botMessageId: string | null
    }
  | {
      kind: 'complete'
      step: null
      savedAnswer: { stepKey: string; answer: unknown }
      flowCompleted: true
      roomStatus: string
      botMessageId: null
    }
  | {
      kind: 'duplicate'
      step: FlowStepPayload
      savedAnswer: { stepKey: string; answer: string | null }
      flowCompleted: boolean
      roomStatus: string
      botMessageId: null
    }
  | {
      kind: 'invalid'
      step: FlowStepPayload
      hint: string
      savedAnswer: null
      flowCompleted: false
      roomStatus: string
      botMessageId: null
    }

function normalizeFlowAnswer(answer: FlowAnswer | null): string | null {
  if (answer == null) return null
  return Array.isArray(answer) ? answer.join(', ') : String(answer)
}

type QualificationColumn =
  | 'propertyType'
  | 'budget'
  | 'purpose'
  | 'timeline'
  | 'contactPreference'

/** Maps a configurable flow qualification field to its structured column. */
function qualificationColumnFor(field: string): QualificationColumn | null {
  switch (field) {
    case 'PROPERTY_TYPE':
      return 'propertyType'
    case 'BUDGET':
      return 'budget'
    case 'PURPOSE':
      return 'purpose'
    case 'TIMELINE':
      return 'timeline'
    case 'CONTACT_PREFERENCE':
      return 'contactPreference'
    default:
      return null
  }
}

function toStepPayload(step: FlowStep | null): FlowStepPayload {
  if (!step) return null
  return {
    key: step.key,
    question: step.prompt,
    type: step.type,
    required: step.required,
    options: Array.isArray(step.options) ? step.options.map((o) => o.value) : [],
  }
}

function logFlowConfigurationChanged(
  room: { id: string; domainId: string },
  currentStepKey: string,
  activeStepCount: number,
  phase: 'answer' | 'duplicate' | 'advance' | 'missing-next'
) {
  logger.warn('flow configuration changed', {
    domainId: room.domainId,
    roomId: room.id,
    currentStepKey,
    activeStepCount,
    phase,
  })
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = (error as { code?: unknown }).code
  return code === 'P2002'
}

async function getCompletionActions(domainId: string) {
  const chatBot = await client.chatBot.findUnique({ where: { domainId } })
  const actions: Array<{ type: string; label: string }> = []
  if (chatBot?.bookingEnabled) actions.push({ type: 'book', label: 'Book a call' })
  if (chatBot?.handoffEnabled) actions.push({ type: 'handoff', label: 'Talk to a person' })
  actions.push({ type: 'finish', label: 'No thanks' })
  return actions
}

async function startFlow(room: {
  id: string
  domainId: string
  currentStepKey: string | null
  status: string
}): Promise<Response> {
  const flowResult = await advanceFlow(client, room.domainId, room.currentStepKey, undefined)
  if (flowResult.kind === 'config-changed') {
    logger.warn('flow configuration changed during consent', {
      domainId: room.domainId,
      roomId: room.id,
      currentStepKey: room.currentStepKey,
    })
    throw new HttpError(409, 'FLOW_CONFIGURATION_CHANGED')
  }
  const next = flowResult.nextStep
  if (next && !room.currentStepKey) {
    // Claim the first step atomically so two quick taps cannot post the
    // opening question twice.
    const claimed = await client.chatRoom.updateMany({
      where: { id: room.id, currentStepKey: null, flowCompletedAt: null },
      data: { currentStepKey: next.key, lastActivityAt: new Date() },
    })
    if (claimed.count === 0) {
      return NextResponse.json({
        ok: true,
        room: { status: room.status },
        messages: [],
        currentStep: toStepPayload(next),
        flowCompleted: false,
      })
    }
  }
  return await handleFlowStep(room, flowResult)
}

async function handleFlowStep(
  room: { domainId: string; currentStepKey: string | null; id: string; status: string },
  result: { kind: string; nextStep?: FlowStep | null; step?: any }
): Promise<Response> {
  const next = (result as any).nextStep ?? (result as any).step ?? null
  if (next) {
    await client.chatRoom.update({
      where: { id: room.id },
      data: { currentStepKey: next.key, lastActivityAt: new Date() },
    })
    const botMsg = await client.chatMessage.create({
      data: { chatRoomId: room.id, message: next.prompt, senderType: 'BOT', kind: 'FLOW_PROMPT' },
    })
    await publishMessageCreated(room.id, botMsg.id, room.domainId)
    const stepPayload = {
      key: next.key,
      question: next.prompt,
      type: next.type,
      required: next.required,
      options: Array.isArray(next.options) ? next.options.map((o: any) => o.value) : [],
    }
    return NextResponse.json({
      ok: true,
      room: { status: room.status },
      messages: [{ id: botMsg.id, senderType: 'BOT', kind: 'FLOW_PROMPT', content: next.prompt }],
      currentStep: stepPayload,
      flowCompleted: false,
    })
  }
  await client.chatRoom.update({
    where: { id: room.id },
    data: { flowCompletedAt: new Date(), currentStepKey: null, lastActivityAt: new Date() },
  })
  return NextResponse.json({
    ok: true,
    room: { status: room.status },
    messages: [],
    currentStep: null,
    flowCompleted: true,
  })
}

// The AI sales agent can take several model calls per message.
export const maxDuration = 60
