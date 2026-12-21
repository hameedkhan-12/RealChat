import { NextResponse } from 'next/server'
import { client } from '@/lib/prisma'
import { handle, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireWidgetSession } from '@/lib/widget-auth'

export const GET = handle(async (req: Request) => {
  const { room } = await requireWidgetSession(req)
  const rl = await rateLimit(`msgs:room:${room.id}`, 60, 60, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  // Closed conversations cannot receive new messages or be fetched
  if (room.status === 'CLOSED') throw new HttpError(409, 'ROOM_CLOSED')

  const [messages, step] = await Promise.all([
    client.chatMessage.findMany({
      where: { chatRoomId: room.id },
      orderBy: { createdAt: 'asc' },
      take: 200,
      select: { id: true, senderType: true, message: true, createdAt: true, kind: true },
    }),
    // The open question's choices, so a reloaded chat still shows its buttons.
    room.status === 'BOT' && room.currentStepKey
      ? client.flowStep.findFirst({
          where: { domainId: room.domainId, key: room.currentStepKey, isActive: true },
          select: { options: true, type: true },
        })
      : null,
  ])
  const currentStepOptions = Array.isArray(step?.options)
    ? (step.options as Array<{ value?: unknown }>).map((o) => String(o?.value ?? '')).filter(Boolean)
    : []
  // The open question is the newest flow prompt. Its id tells the widget which
  // bubble the buttons belong to, so a late response can never put one
  // question's buttons on another question.
  const currentStepMessageId = step
    ? ([...messages].reverse().find((m) => m.senderType === 'BOT' && m.kind === 'FLOW_PROMPT')?.id ?? null)
    : null

  return NextResponse.json(
    {
      ok: true,
      chatRoomId: room.id,
      status: room.status,
      consentGiven: Boolean(room.consentAt),
      currentStepKey: room.currentStepKey,
      currentStepOptions,
      currentStepType: step?.type ?? null,
      currentStepMessageId,
      flowCompleted: room.flowCompletedAt != null,
      messages: messages.map((m) => ({
        id: m.id,
        role: m.senderType === 'VISITOR' ? 'user' : m.senderType === 'AGENT' ? 'agent' : 'assistant',
        content: m.message,
        createdAt: m.createdAt,
      })),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  )
})
