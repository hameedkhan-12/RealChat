import { NextResponse } from 'next/server'
import { handle, HttpError } from '@/lib/http'
import { getClientIp, rateLimit } from '@/lib/rate-limit'
import { generateAvailableSlots } from '@/lib/slots'
import { requireBookablePlan } from '@/server/payment-plans'

type Ctx = { params: Promise<{ token: string }> }

const DAYS = 14

/** Open visit slots for the next two weeks, for the "Book a visit" button. */
export const GET = handle(async (req: Request, ctx: Ctx) => {
  const { token } = await ctx.params
  const rl = await rateLimit(`plan-slots:${getClientIp(req)}`, 30, 60, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')
  const plan = await requireBookablePlan(token)
  const from = new Date()
  const to = new Date(from.getTime() + Math.min(DAYS, plan.domain.maxDaysAhead) * 86_400_000)
  const slots = await generateAvailableSlots(plan.domainId, plan.domain, from, to)
  return NextResponse.json(
    { ok: true, timezone: plan.domain.timezone, videoVisits: plan.domain.videoVisitsEnabled, slots: slots.filter((s) => s.available).map((s) => ({ startsAt: s.start.toISOString(), date: s.dateLocal, time: s.startLocal })) },
    { headers: { 'Cache-Control': 'no-store' } }
  )
})
