import { NextResponse } from 'next/server'
import { client } from '@/lib/prisma'
import { handle, readJson, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireDomainAccess } from '@/lib/auth'
import { z } from 'zod'
import { createAgentMessage, publishMessageCreated } from '@/server/conversation-ownership'
import { sendAgentWhatsAppReply } from '@/server/communications/whatsapp/whatsapp.service'

const AgentMessageBody = z.object({
  domainId: z.string().uuid(),
  chatRoomId: z.string().uuid(),
  content: z.string().trim().min(1).max(2000),
  // Optional client-generated key so a retried send does not duplicate the
  // message. The unique (chatRoomId, idempotencyKey) constraint is the backstop.
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
})

export const POST = handle(async (req: Request): Promise<NextResponse> => {
  const ip = getClientIp(req)
  const rl = await rateLimit(`agent:msg:${ip}`, 30, 60)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, AgentMessageBody, 16_384)

  // Membership is checked against the claimed domain; the service then proves
  // the room actually belongs to that same domain.
  const { user } = await requireDomainAccess(input.domainId, 'AGENT')

  // Atomic: row lock + tenant/ownership/status validation + message insert.
  const message = await client.$transaction(async (tx) => {
    return createAgentMessage(tx, {
      roomId: input.chatRoomId,
      domainId: input.domainId,
      clerkUserId: user.id,
      content: input.content,
      idempotencyKey: input.idempotencyKey,
    })
  }, { maxWait: 10_000, timeout: 15_000 })

  // Only after the transaction has committed. Publishes to the room channel
  // (open transcript) and the domain channel (inbox).
  await publishMessageCreated(input.chatRoomId, message.id, input.domainId)

  if (message.channel === 'WHATSAPP') {
    const sent = await sendAgentWhatsAppReply({
      domainId: input.domainId,
      roomId: input.chatRoomId,
      messageId: message.id,
      content: input.content,
    })
    if (!sent.accepted) {
      return NextResponse.json(
        { ok: true, message, whatsapp: { accepted: false, error: sent.error } },
        { status: 200 }
      )
    }
  }

  return NextResponse.json({ ok: true, message })
})
