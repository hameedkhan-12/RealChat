import { NextResponse } from 'next/server'
import { handle, readJson, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireDomainAccess } from '@/lib/auth'
import { z } from 'zod'
import { takeOverConversation } from '@/server/conversation-ownership'

const TakeoverBody = z.object({
  domainId: z.string().uuid(),
  chatRoomId: z.string().uuid(),
})

export const POST = handle(async (req: Request): Promise<NextResponse> => {
  const ip = getClientIp(req)
  const rl = await rateLimit(`takeover:${ip}`, 10, 60)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, TakeoverBody, 4_096)

  const { user } = await requireDomainAccess(input.domainId, 'AGENT')

  // Delegate to centralized ownership service (atomic BOT|WAITING_AGENT → LIVE,
  // concurrent-safe: exactly one winner; never silently steals a LIVE room).
  const result = await takeOverConversation(input.chatRoomId, input.domainId, user.id)

  return NextResponse.json({ ok: true, chatRoom: result.chatRoom })
})
