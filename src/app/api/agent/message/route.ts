import { NextResponse } from 'next/server'
import { handle, readJson, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireDomainAccess } from '@/lib/auth'
import { AgentMessageBody, sendAgentMessage } from '@/server/conversations/agent-send'

export const POST = handle(async (req: Request): Promise<NextResponse> => {
  const ip = getClientIp(req)
  const rl = await rateLimit(`agent:msg:${ip}`, 30, 60)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, AgentMessageBody, 16_384)

  // Membership is checked against the claimed domain; the service then proves
  // the room actually belongs to that same domain.
  const { user } = await requireDomainAccess(input.domainId, 'AGENT')
  const result = await sendAgentMessage(user.id, input)
  return NextResponse.json({ ok: true, ...result })
})
