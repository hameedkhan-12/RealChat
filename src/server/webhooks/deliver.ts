import 'server-only'
import crypto from 'crypto'
import http from 'http'
import https from 'https'
import { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { decryptSecret } from '@/lib/secret-box'
import { WEBHOOK_API_VERSION, type WebhookEnvelope } from '@/lib/webhooks/events'
import { signWebhook } from './signing'
import { isPrivateAddress, safeLookup } from './url-safety'
import net from 'net'
import { getEnv } from '@/env'

/** Delay before attempt n+1, after n failed attempts. 8 attempts over ~45h. */
export const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 43_200_000, 86_400_000]
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1
/** An endpoint that fails this many attempts in a row is switched off. */
export const DISABLE_AFTER_FAILURES = 60
const TIMEOUT_MS = 10_000

export type SendResult = { ok: boolean; statusCode: number | null; error: string | null }
export type WebhookSender = (input: { url: string; headers: Record<string, string>; body: string }) => Promise<SendResult>

/** POST without following redirects, through the private-address guard. */
export const httpSender: WebhookSender = ({ url, headers, body }) =>
  new Promise((resolve) => {
    const target = new URL(url)
    // Sockets skip `lookup` for IP literals, so check those here.
    const host = target.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && isPrivateAddress(host) && getEnv().WEBHOOKS_ALLOW_PRIVATE_URLS !== 'true') {
      return resolve({ ok: false, statusCode: null, error: 'WEBHOOK_URL_PRIVATE' })
    }
    const transport = target.protocol === 'http:' ? http : https
    const req = transport.request(
      target,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Length': Buffer.byteLength(body).toString() },
        lookup: safeLookup,
        timeout: TIMEOUT_MS,
      },
      (res) => {
        // Drain without buffering: only the status matters.
        res.resume()
        const statusCode = res.statusCode ?? 0
        const ok = statusCode >= 200 && statusCode < 300
        resolve({ ok, statusCode, error: ok ? null : `HTTP ${statusCode}` })
      }
    )
    req.on('timeout', () => req.destroy(new Error('TIMEOUT')))
    req.on('error', (error: NodeJS.ErrnoException) =>
      resolve({ ok: false, statusCode: null, error: (error.code ?? error.message).slice(0, 200) })
    )
    req.end(body)
  })

function headersFor(secret: string, envelope: { id: string; type: string }, deliveryId: string, body: string, now: Date) {
  const timestamp = Math.floor(now.getTime() / 1000)
  return {
    'Content-Type': 'application/json',
    'User-Agent': 'RealChat-Webhooks/1.0',
    'X-RealChat-Event': envelope.type,
    'X-RealChat-Event-Id': envelope.id,
    'X-RealChat-Delivery': deliveryId,
    'X-RealChat-Signature': signWebhook(secret, timestamp, body),
  }
}

async function claim(limit: number, now: Date): Promise<string[]> {
  const nowSql = Prisma.sql`${now.toISOString()}::timestamp`
  const staleSql = Prisma.sql`${new Date(now.getTime() - 5 * 60_000).toISOString()}::timestamp`
  const rows = await client.$queryRaw<{ id: string }[]>(Prisma.sql`
    UPDATE "WebhookDelivery" AS d
    SET "status" = 'PROCESSING'::"WebhookDeliveryStatus",
        "attempts" = d."attempts" + 1,
        "updatedAt" = ${nowSql}
    WHERE d."id" IN (
      SELECT w."id" FROM "WebhookDelivery" w
      WHERE (w."status" = 'PENDING'::"WebhookDeliveryStatus"
              AND (w."nextAttemptAt" IS NULL OR w."nextAttemptAt" <= ${nowSql}))
         OR (w."status" = 'PROCESSING'::"WebhookDeliveryStatus" AND w."updatedAt" < ${staleSql})
      ORDER BY w."createdAt" ASC, w."id" ASC
      LIMIT ${Math.min(Math.max(limit, 1), 200)}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING d."id"
  `)
  return rows.map((r) => r.id)
}

async function attempt(deliveryId: string, now: Date, send: WebhookSender): Promise<'sent' | 'retried' | 'failed'> {
  const delivery = await client.webhookDelivery.findUnique({
    where: { id: deliveryId },
    include: { endpoint: true },
  })
  if (!delivery) return 'failed'
  const { endpoint } = delivery
  const fail = async (error: string, statusCode: number | null, retryable: boolean) => {
    const final = !retryable || delivery.attempts >= MAX_ATTEMPTS
    await client.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: final ? 'FAILED' : 'PENDING',
        nextAttemptAt: final ? null : new Date(now.getTime() + RETRY_DELAYS_MS[Math.min(delivery.attempts, RETRY_DELAYS_MS.length) - 1]),
        lastStatusCode: statusCode,
        lastError: error,
      },
    })
    return final ? ('failed' as const) : ('retried' as const)
  }

  if (!endpoint.isActive) return fail('ENDPOINT_DISABLED', null, false)
  const secret = decryptSecret(delivery.domainId, endpoint.secretCiphertext)
  if (!secret) return fail('SECRET_UNREADABLE', null, false)

  const body = JSON.stringify(delivery.payload)
  const envelope = delivery.payload as unknown as WebhookEnvelope
  const result = await send({ url: endpoint.url, headers: headersFor(secret, envelope, delivery.id, body, now), body })

  if (result.ok) {
    await client.$transaction([
      client.webhookDelivery.update({
        where: { id: delivery.id },
        data: { status: 'SUCCEEDED', deliveredAt: now, lastStatusCode: result.statusCode, lastError: null, nextAttemptAt: null },
      }),
      client.webhookEndpoint.update({
        where: { id: endpoint.id },
        data: { consecutiveFailures: 0, lastSuccessAt: now },
      }),
    ])
    return 'sent'
  }

  // 410 Gone means the receiver retired this URL on purpose.
  const gone = result.statusCode === 410
  const updated = await client.webhookEndpoint.update({
    where: { id: endpoint.id },
    data: { consecutiveFailures: { increment: 1 }, lastFailureAt: now },
    select: { consecutiveFailures: true },
  })
  if (gone || updated.consecutiveFailures >= DISABLE_AFTER_FAILURES) {
    await client.webhookEndpoint.update({
      where: { id: endpoint.id },
      data: { isActive: false, disabledReason: gone ? 'ENDPOINT_GONE' : 'TOO_MANY_FAILURES' },
    })
    logger.warn('webhook endpoint disabled', { endpointId: endpoint.id, domainId: endpoint.domainId, gone })
  }
  return fail(result.error ?? 'FAILED', result.statusCode, !gone)
}

export type WebhookProcessResult = { claimed: number; sent: number; retried: number; failed: number }

/** Claims due deliveries and sends them. Safe to run from several workers. */
export async function processWebhookDeliveries(
  input: { limit?: number; now?: Date; send?: WebhookSender } = {}
): Promise<WebhookProcessResult> {
  const now = input.now ?? new Date()
  const send = input.send ?? httpSender
  const ids = await claim(input.limit ?? 50, now)
  const result: WebhookProcessResult = { claimed: ids.length, sent: 0, retried: 0, failed: 0 }
  for (const id of ids) {
    try {
      result[await attempt(id, now, send)] += 1
    } catch (error) {
      logger.error('webhook delivery crashed', { deliveryId: id, error: error instanceof Error ? error.message : String(error) })
      // Left PROCESSING: the lease makes it eligible again in five minutes.
    }
  }
  return result
}

/** Sends a `ping` now so the owner can check the URL and signature. */
export async function sendTestWebhook(
  endpointId: string,
  domainId: string,
  send: WebhookSender = httpSender
): Promise<SendResult & { deliveryId: string }> {
  const domain = await client.domain.findUniqueOrThrow({ where: { id: domainId }, select: { id: true, name: true } })
  const eventId = crypto.randomUUID()
  const envelope: WebhookEnvelope = {
    id: eventId,
    type: 'ping',
    apiVersion: WEBHOOK_API_VERSION,
    createdAt: new Date().toISOString(),
    domain,
    data: { message: 'Test event from RealChat.' },
  }
  const delivery = await client.webhookDelivery.create({
    data: {
      domainId,
      endpointId,
      eventId,
      eventType: 'ping',
      payload: envelope as unknown as Prisma.InputJsonValue,
      idempotencyKey: `${endpointId}:ping:${eventId}`,
      status: 'PROCESSING',
      attempts: 1,
    },
  })
  const endpoint = await client.webhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } })
  const secret = decryptSecret(domainId, endpoint.secretCiphertext)
  const now = new Date()
  const body = JSON.stringify(envelope)
  const result = secret
    ? await send({ url: endpoint.url, headers: headersFor(secret, envelope, delivery.id, body, now), body })
    : { ok: false, statusCode: null, error: 'SECRET_UNREADABLE' }
  await client.webhookDelivery.update({
    where: { id: delivery.id },
    data: {
      status: result.ok ? 'SUCCEEDED' : 'FAILED',
      deliveredAt: result.ok ? now : null,
      lastStatusCode: result.statusCode,
      lastError: result.error,
    },
  })
  return { ...result, deliveryId: delivery.id }
}
