import 'server-only'
import type { Prisma } from '@prisma/client'
import { Prisma as PrismaRuntime } from '@prisma/client'
import { client } from '@/lib/prisma'
import type { CommunicationChannel, CommunicationEventType } from '@/lib/communications'
import type { DeliveryMetadata } from './communication.types'
import { flushDeliveriesAfterResponse } from './flush'

type Db = Prisma.TransactionClient | typeof client

export type EnqueueDeliveryInput = {
  domainId: string
  channel: CommunicationChannel
  eventType: CommunicationEventType
  recipient: string
  templateKey: string
  idempotencyKey: string
  leadId?: string | null
  roomId?: string | null
  metadata?: DeliveryMetadata | null
}

/**
 * Transactional, idempotent enqueue. Designed to be called with the same
 * transaction client as the business operation. `skipDuplicates` compiles to
 * `ON CONFLICT DO NOTHING`, so retries and concurrent writers cannot enqueue a
 * second notification and cannot poison the caller's transaction.
 */
export async function enqueueDelivery(db: Db, input: EnqueueDeliveryInput): Promise<number> {
  const result = await db.communicationDelivery.createMany({
    data: [
      {
        domainId: input.domainId,
        channel: input.channel,
        eventType: input.eventType,
        recipient: input.recipient,
        templateKey: input.templateKey,
        idempotencyKey: input.idempotencyKey,
        leadId: input.leadId ?? null,
        roomId: input.roomId ?? null,
        metadata: input.metadata
          ? (input.metadata as Prisma.InputJsonValue)
          : PrismaRuntime.JsonNull,
      },
    ],
    skipDuplicates: true,
  })
  if (result.count > 0) flushDeliveriesAfterResponse(input.channel)
  return result.count
}

type ClaimedRow = { id: string }

/**
 * Atomically claims up to `limit` deliveries with `FOR UPDATE SKIP LOCKED`.
 * Concurrent workers always receive disjoint rows. Stale PROCESSING rows from
 * a crashed worker become eligible again after the lease.
 */
export async function claimDeliveries(input: {
  channel: CommunicationChannel
  limit?: number
  now?: Date
  staleAfterMinutes?: number
}): Promise<string[]> {
  const now = input.now ?? new Date()
  const staleBefore = new Date(now.getTime() - (input.staleAfterMinutes ?? 5) * 60_000)
  // Prisma DateTime columns are timestamp(3) without a timezone and store UTC.
  // Bind UTC strings with an explicit cast so the database session timezone
  // cannot shift the comparison window.
  const nowSql = PrismaRuntime.sql`${now.toISOString()}::timestamp`
  const staleSql = PrismaRuntime.sql`${staleBefore.toISOString()}::timestamp`
  const rows = await client.$queryRaw<ClaimedRow[]>(PrismaRuntime.sql`
    UPDATE "CommunicationDelivery" AS d
    SET "status" = 'PROCESSING'::"CommunicationDeliveryStatus",
        "attempts" = d."attempts" + 1,
        "updatedAt" = ${nowSql}
    WHERE d."id" IN (
      SELECT c."id"
      FROM "CommunicationDelivery" c
      WHERE c."channel" = ${input.channel}::"CommunicationChannel"
        AND (
          (c."status" = 'PENDING'::"CommunicationDeliveryStatus"
            AND (c."nextAttemptAt" IS NULL OR c."nextAttemptAt" <= ${nowSql}))
          OR (c."status" = 'PROCESSING'::"CommunicationDeliveryStatus"
            AND c."updatedAt" < ${staleSql})
        )
      ORDER BY c."createdAt" ASC, c."id" ASC
      LIMIT ${Math.min(Math.max(input.limit ?? 20, 1), 100)}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING d."id"
  `)
  return rows.map((row) => row.id)
}
