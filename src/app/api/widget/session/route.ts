import { randomUUID } from 'crypto'
import { NextResponse } from 'next/server'
import { getEnv } from '@/env'
import { client } from '@/lib/prisma'
import { handle, readJson, assertSameOrigin, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { createSessionToken } from '@/lib/session'
import { decryptWidgetSessionToken, encryptWidgetSessionToken } from '@/lib/session-token'
import { getTurnstileConfig, verifyTurnstile } from '@/lib/widget-auth'
import { SessionBody } from '@/lib/validation'
import { buildTouch, hasAcquisitionData } from '@/lib/attribution'
import { logger } from '@/lib/logger'
import {
  recordAttributionTouch,
  recordConversationStarted,
} from '@/server/attribution'

const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const

type ResolvedSession = { token: string; chatRoomId: string }

function sessionResponse(session: ResolvedSession) {
  return NextResponse.json(
    { ok: true, sessionToken: session.token, chatRoomId: session.chatRoomId },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}

/**
 * Resolve an existing idempotent session under a row lock.
 *
 * - If the encrypted token is recoverable, return it unchanged. This is what
 *   keeps every successful response's token valid: retries and concurrent
 *   requests never overwrite another request's hash.
 * - If the row predates encryption (or the ciphertext cannot be decrypted after
 *   a key rotation), rotate once while holding the lock, so concurrent retries
 *   all observe and return the same replacement token.
 */
async function resolveIdempotentSession(
  domainId: string,
  idempotencyKey: string
): Promise<ResolvedSession | null> {
  return client.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      Array<{ id: string; sessionTokenCiphertext: string | null; lastActivityAt: Date }>
    >`
      SELECT "id", "sessionTokenCiphertext", "lastActivityAt"
      FROM "ChatRoom"
      WHERE "domainId" = ${domainId}::uuid
        AND "idempotencyKey" = ${idempotencyKey}
      FOR UPDATE
    `
    const row = rows[0]
    if (!row) return null

    const storedToken = row.sessionTokenCiphertext
      ? decryptWidgetSessionToken(domainId, row.id, row.sessionTokenCiphertext)
      : null
    const ttlMs = getEnv().WIDGET_SESSION_TTL_HOURS * 3_600_000
    const expired = Date.now() - row.lastActivityAt.getTime() > ttlMs

    // A successful initialization must never hand back an unusable token. If
    // the idempotent room outlived its TTL (e.g. the client retried days
    // later), rotate it rather than returning an expired token.
    if (storedToken && !expired) {
      await tx.chatRoom.update({
        where: { id: row.id },
        data: { lastActivityAt: new Date() },
      })
      return { token: storedToken, chatRoomId: row.id }
    }

    const rotated = createSessionToken()
    await tx.chatRoom.update({
      where: { id: row.id },
      data: {
        sessionTokenHash: rotated.hash,
        sessionTokenCiphertext: encryptWidgetSessionToken(domainId, row.id, rotated.token),
        lastActivityAt: new Date(),
      },
    })
    return { token: rotated.token, chatRoomId: row.id }
  }, TX_OPTIONS)
}

export const POST = handle(async (req: Request) => {
  assertSameOrigin(req)
  const ip = getClientIp(req)
  const minute = await rateLimit(`sess:ip:${ip}`, 10, 60, true)
  const day = await rateLimit(`sess:ipday:${ip}`, 100, 86_400, true)
  if (!minute.success || !day.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, SessionBody, 4096)

  const domain = await client.domain.findUnique({
    where: { publicKey: input.key },
    select: { id: true, channels: { where: { type: 'WIDGET' }, select: { id: true }, take: 1 } },
  })
  if (!domain) throw new HttpError(404, 'UNKNOWN_KEY')
  const perKey = await rateLimit(`sess:key:${input.key}`, 300, 60, true)
  if (!perKey.success) throw new HttpError(429, 'RATE_LIMITED')

  const turnstile = getTurnstileConfig()
  if (turnstile.misconfigured) throw new HttpError(500, 'TURNSTILE_MISCONFIGURED')
  if (turnstile.enabled && !(await verifyTurnstile(input.turnstileToken, ip))) throw new HttpError(403, 'BOT_CHECK_FAILED')

  // Reuse the existing attribution capture (page URL + UTM) and normalize it
  // once, server-side. Referrer/click IDs are optional additional metadata.
  const startedAt = new Date()
  const touch = buildTouch({
    pageUrl: input.pageUrl,
    utm: input.utm,
    referrer: input.referrer,
    gclid: input.gclid,
    fbclid: input.fbclid,
    at: startedAt,
  })

  // Idempotency: a client that lost the response after the transaction committed
  // can retry with the same key and receive the exact same token/room instead of
  // creating a duplicate customer + room or invalidating an in-flight token.
  if (input.idempotencyKey) {
    const existing = await resolveIdempotentSession(domain.id, input.idempotencyKey)
    if (existing) {
      // A repeated initialization may carry a newer campaign (for example the
      // page was reloaded with different UTM parameters). Keep the room's
      // first touch immutable and only advance the last touch when the retry
      // actually contains acquisition data.
      if (hasAcquisitionData(touch)) {
        // A retry must never fail because the analytics write did; the session
        // token/room is the business-critical response.
        try {
          await recordAttributionTouch({
            domainId: domain.id,
            roomId: existing.chatRoomId,
            touch,
          })
        } catch (error) {
          logger.warn('attribution touch failed during session retry', {
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
      return sessionResponse(existing)
    }
  }

  const { token, hash } = createSessionToken()
  // Generate the room id up front so the encrypted token can be bound to it
  // (AAD) before the insert.
  const roomId = randomUUID()
  const sessionTokenCiphertext = input.idempotencyKey
    ? encryptWidgetSessionToken(domain.id, roomId, token)
    : null

  try {
    await client.$transaction(async (tx) => {
      const customer = await tx.customer.create({
        data: { domainId: domain.id },
        select: { id: true },
      })
      await tx.chatRoom.create({
        data: {
          id: roomId,
          domainId: domain.id,
          channelId: domain.channels[0]?.id ?? null,
          customerId: customer.id,
          sessionTokenHash: hash,
          sessionTokenCiphertext,
          idempotencyKey: input.idempotencyKey ?? null,
          pageUrl: input.pageUrl ?? null,
          utm: input.utm ?? undefined,
          referrer: touch.referrer,
          gclid: touch.gclid,
          fbclid: touch.fbclid,
          landingPath: touch.landingPath,
          locale: input.locale ?? null,
        },
        select: { id: true },
      })
      await recordConversationStarted(tx, {
        domainId: domain.id,
        roomId,
        occurredAt: startedAt,
      })
    }, TX_OPTIONS)
  } catch (e: any) {
    // Concurrent insert race on (domainId, idempotencyKey): the winner's
    // transaction has committed, so recover its token rather than overwriting
    // the hash with this request's now-unused token.
    if (e?.code === 'P2002' && input.idempotencyKey) {
      const existing = await resolveIdempotentSession(domain.id, input.idempotencyKey)
      if (existing) return sessionResponse(existing)
    }
    throw e
  }

  return sessionResponse({ token, chatRoomId: roomId })
})
