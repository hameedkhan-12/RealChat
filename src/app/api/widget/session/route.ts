import { NextResponse } from 'next/server'
import { client } from '@/lib/prisma'
import { handle, readJson, assertSameOrigin, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { createSessionToken } from '@/lib/session'
import { getTurnstileConfig, verifyTurnstile } from '@/lib/widget-auth'
import { SessionBody } from '@/lib/validation'

export const POST = handle(async (req: Request) => {
  assertSameOrigin(req)
  const ip = getClientIp(req)
  const minute = await rateLimit(`sess:ip:${ip}`, 10, 60, true)
  const day = await rateLimit(`sess:ipday:${ip}`, 100, 86_400, true)
  if (!minute.success || !day.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, SessionBody, 4096)

  const domain = await client.domain.findUnique({ where: { publicKey: input.key }, select: { id: true } })
  if (!domain) throw new HttpError(404, 'UNKNOWN_KEY')
  const perKey = await rateLimit(`sess:key:${input.key}`, 300, 60, true)
  if (!perKey.success) throw new HttpError(429, 'RATE_LIMITED')

  const turnstile = getTurnstileConfig()
  if (turnstile.misconfigured) throw new HttpError(500, 'TURNSTILE_MISCONFIGURED')
  if (turnstile.enabled && !(await verifyTurnstile(input.turnstileToken, ip))) throw new HttpError(403, 'BOT_CHECK_FAILED')

  const { token, hash } = createSessionToken()

  // Idempotency: a client that lost the response after the transaction committed
  // can retry with the same key and receive a fresh token for the existing room
  // instead of creating a duplicate customer + room.
  if (input.idempotencyKey) {
    const existing = await client.chatRoom.findUnique({
      where: { domainId_idempotencyKey: { domainId: domain.id, idempotencyKey: input.idempotencyKey } },
      select: { id: true },
    })
    if (existing) {
      await client.chatRoom.update({
        where: { id: existing.id },
        data: { sessionTokenHash: hash, lastActivityAt: new Date() },
      })
      return NextResponse.json(
        { ok: true, sessionToken: token, chatRoomId: existing.id },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }
  }

  let roomId: string
  try {
    const room = await client.$transaction(async (tx) => {
      const customer = await tx.customer.create({
        data: { domainId: domain.id },
        select: { id: true },
      })
      return tx.chatRoom.create({
        data: {
          domainId: domain.id,
          customerId: customer.id,
          sessionTokenHash: hash,
          idempotencyKey: input.idempotencyKey ?? null,
          pageUrl: input.pageUrl ?? null,
          utm: input.utm ?? undefined,
          locale: input.locale ?? null,
        },
        select: { id: true },
      })
    }, { maxWait: 10_000, timeout: 15_000 })
    roomId = room.id
  } catch (e: any) {
    // Concurrent insert race on (domainId, idempotencyKey): reuse the winner.
    if (e?.code === 'P2002' && input.idempotencyKey) {
      const existing = await client.chatRoom.findUnique({
        where: { domainId_idempotencyKey: { domainId: domain.id, idempotencyKey: input.idempotencyKey } },
        select: { id: true },
      })
      if (existing) {
        await client.chatRoom.update({
          where: { id: existing.id },
          data: { sessionTokenHash: hash, lastActivityAt: new Date() },
        })
        return NextResponse.json(
          { ok: true, sessionToken: token, chatRoomId: existing.id },
          { headers: { 'Cache-Control': 'no-store' } }
        )
      }
    }
    throw e
  }

  return NextResponse.json(
    { ok: true, sessionToken: token, chatRoomId: roomId },
    { headers: { 'Cache-Control': 'no-store' } }
  )
})
