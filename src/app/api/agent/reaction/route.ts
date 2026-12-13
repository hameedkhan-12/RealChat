import { NextResponse } from 'next/server'
import { z } from 'zod'
import { handle, readJson, HttpError } from '@/lib/http'
import { rateLimit } from '@/lib/rate-limit'
import { requireDomainAccess } from '@/lib/auth'
import { publishMessageUpdated } from '@/server/conversation-ownership'
import { sendAgentWhatsAppReaction } from '@/server/communications/whatsapp/whatsapp.service'

const Body = z.object({
  domainId: z.string().uuid(),
  chatRoomId: z.string().uuid(),
  messageId: z.string().uuid(),
  // One emoji (a few code points with modifiers); empty removes the reaction.
  emoji: z.string().max(16),
})

/** React to a message in a WhatsApp conversation. */
export const POST = handle(async (req: Request): Promise<NextResponse> => {
  const input = await readJson(req, Body, 2048)
  const { user } = await requireDomainAccess(input.domainId, 'AGENT')
  const rl = await rateLimit(`agent:reaction:${user.id}`, 60, 60)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const result = await sendAgentWhatsAppReaction({
    domainId: input.domainId,
    roomId: input.chatRoomId,
    messageId: input.messageId,
    emoji: input.emoji,
  })
  if (!result.accepted) {
    return NextResponse.json({ ok: false, error: result.error ?? 'WHATSAPP_SEND_FAILED' }, { status: 502 })
  }
  await publishMessageUpdated(input.chatRoomId, input.messageId, input.domainId)
  return NextResponse.json({ ok: true })
})
