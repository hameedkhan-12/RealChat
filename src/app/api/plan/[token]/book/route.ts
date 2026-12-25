import { NextResponse } from 'next/server'
import { z } from 'zod'
import { assertSameOrigin, handle, HttpError, readJson } from '@/lib/http'
import { getClientIp, rateLimit } from '@/lib/rate-limit'
import { bookVisitFromPlan } from '@/server/payment-plans'

type Ctx = { params: Promise<{ token: string }> }

const Body = z.object({
  startsAt: z.string().datetime(),
  name: z.string().trim().min(2).max(100),
  phone: z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid phone number'),
  email: z.string().trim().email().max(200).optional().or(z.literal('')),
  visitorTimezone: z.string().max(64).optional(),
  mode: z.enum(['SITE', 'VIDEO']).optional(),
})

/** The buyer books a site visit from their payment-plan page. */
export const POST = handle(async (req: Request, ctx: Ctx) => {
  assertSameOrigin(req)
  const { token } = await ctx.params
  const rl = await rateLimit(`plan-book:${getClientIp(req)}`, 5, 600, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')
  const input = await readJson(req, Body, 4096)
  const result = await bookVisitFromPlan({
    token,
    startsAt: new Date(input.startsAt),
    name: input.name,
    phone: input.phone,
    email: input.email || null,
    visitorTimezone: input.visitorTimezone ?? null,
    mode: input.mode,
  })
  return NextResponse.json(
    { ok: true, startsAt: result.startsAt.toISOString() },
    { headers: { 'Cache-Control': 'no-store' } }
  )
})
