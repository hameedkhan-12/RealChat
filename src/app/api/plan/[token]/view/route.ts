import { NextResponse } from 'next/server'
import { handle } from '@/lib/http'
import { getClientIp, rateLimit } from '@/lib/rate-limit'
import { isLikelyBot } from '@/lib/payment-plans'
import { recordPaymentPlanView } from '@/server/payment-plans'

type Ctx = { params: Promise<{ token: string }> }

/**
 * The buyer's page posts here once it is on screen (link-preview crawlers do
 * not run scripts, and their user agents are skipped too). Always 204, so the
 * response says nothing about whether a token exists.
 */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  const { token } = await ctx.params
  const ip = getClientIp(req)
  const rl = await rateLimit(`plan-view:${ip}:${token}`, 10, 600, true)
  if (rl.success && !isLikelyBot(req.headers.get('user-agent'))) await recordPaymentPlanView(token)
  return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
})
