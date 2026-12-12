import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { sendMail } from '@/lib/mail'
import { ensureLeadForRoomStandalone } from '@/server/leads'
import { onAssignLead } from '@/actions/leads'
import { onGetLeadCommunications, onRetryCommunicationDelivery } from '@/actions/communications'
import {
  enqueueDueFollowUpReminders,
  processPendingDeliveries,
} from '@/server/communications/communication.service'
import { claimDeliveries } from '@/server/communications/delivery-store'
import { MAX_DELIVERY_ATTEMPTS } from '@/lib/communications'
import {
  uid,
  seedDomain,
  seedUser,
  seedDomainMember,
  seedCustomer,
  seedRoom,
  seedLead,
  seedFollowUp,
  cleanup,
} from './seed'

function setClerk(clerkId: string | null) {
  vi.mocked(currentUser).mockResolvedValue(clerkId ? ({ id: clerkId } as any) : null)
}

async function setupDomain(options: {
  emails?: string[]
  notifyNewLeadEmail?: boolean
  sendVisitorConfirmation?: boolean
  notifyLeadAssigned?: boolean
  notifyFollowUpReminders?: boolean
} = {}) {
  const domain = await seedDomain()
  await client.domain.update({
    where: { id: domain.id },
    data: {
      notificationEmails: options.emails ?? ['owner@example.com'],
      notifyNewLeadEmail: options.notifyNewLeadEmail ?? true,
      sendVisitorConfirmation: options.sendVisitorConfirmation ?? true,
      notifyLeadAssigned: options.notifyLeadAssigned ?? true,
      notifyFollowUpReminders: options.notifyFollowUpReminders ?? true,
    },
  })
  return domain
}

async function setupLead(domainId: string, email = 'visitor@example.com') {
  const customer = await seedCustomer({ domainId, email, name: 'Jane Visitor', phone: '+14155550100' })
  const room = await seedRoom({ id: uid(), domainId, customerId: customer.id, status: 'BOT' })
  const lead = await seedLead({ domainId, customerId: customer.id, roomId: room.id })
  return { customer, room, lead }
}

async function enqueueTestDelivery(input: {
  domainId: string
  leadId: string
  roomId?: string
  key?: string
  recipient?: string
  eventType?: 'LEAD_CREATED' | 'LEAD_ASSIGNED' | 'FOLLOW_UP_REMINDER'
}) {
  await client.communicationDelivery.create({
    data: {
      domainId: input.domainId,
      leadId: input.leadId,
      roomId: input.roomId ?? null,
      channel: 'EMAIL',
      eventType: input.eventType ?? 'LEAD_CREATED',
      recipient: input.recipient ?? 'owner@example.com',
      templateKey: 'lead-created',
      idempotencyKey: input.key ?? `test:${uid()}`,
    },
  })
}

describe('reliable communication delivery (real PostgreSQL)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(sendMail).mockResolvedValue(undefined as never)
    setClerk(null)
  })

  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('creates lead and visitor confirmation deliveries in the lead transaction, once', async () => {
    const domain = await setupDomain()
    const customer = await seedCustomer({
      domainId: domain.id,
      email: 'jane@example.com',
      phone: '+14155550100',
    })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'BOT' })

    const lead = await ensureLeadForRoomStandalone(room.id)
    expect(lead).toBeTruthy()
    await ensureLeadForRoomStandalone(room.id)

    expect(await client.lead.count({ where: { roomId: room.id } })).toBe(1)
    const deliveries = await client.communicationDelivery.findMany({
      where: { domainId: domain.id, leadId: lead!.id },
      orderBy: { eventType: 'asc' },
    })
    expect(deliveries.map((d) => d.eventType).sort()).toEqual([
      'LEAD_CREATED',
      'VISITOR_CONFIRMATION',
    ])
    expect(deliveries.every((d) => d.status === 'PENDING')).toBe(true)
  })

  it('does not create notifications when preferences are disabled or recipients are missing', async () => {
    const disabled = await setupDomain({ emails: [], notifyNewLeadEmail: false, sendVisitorConfirmation: false })
    const customer = await seedCustomer({ domainId: disabled.id, email: 'jane@example.com' })
    const room = await seedRoom({ id: uid(), domainId: disabled.id, customerId: customer.id, status: 'BOT' })
    const lead = await ensureLeadForRoomStandalone(room.id)
    expect(lead).toBeTruthy()
    expect(
      await client.communicationDelivery.count({ where: { domainId: disabled.id, leadId: lead!.id } })
    ).toBe(0)
  })

  it('notifies the new owner once per real assignment', async () => {
    const domain = await setupDomain()
    const owner = await seedUser({ email: `${uid()}@example.com` })
    const agent = await seedUser({ email: `agent-${uid()}@example.com` })
    await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    const { lead } = await setupLead(domain.id)
    setClerk(owner.clerkId)

    const first = await onAssignLead(lead.id, { assignedToUserId: agent.id })
    expect(first.ok).toBe(true)
    const repeat = await onAssignLead(lead.id, { assignedToUserId: agent.id })
    expect(repeat.ok).toBe(true)
    expect((repeat as any).data.changed).toBe(false)

    const deliveries = await client.communicationDelivery.findMany({
      where: { domainId: domain.id, leadId: lead.id, eventType: 'LEAD_ASSIGNED' },
    })
    expect(deliveries).toHaveLength(1)
    const metadata = deliveries[0].metadata as { assignedByUserId?: string }
    expect(metadata.assignedByUserId).toBe(owner.id)
  })

  it('enqueues at most one reminder per follow-up and never duplicates it', async () => {
    const domain = await setupDomain()
    const agent = await seedUser({ email: `agent-${uid()}@example.com` })
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    const { lead } = await setupLead(domain.id)
    await seedFollowUp({
      domainId: domain.id,
      leadId: lead.id,
      assignedToUserId: agent.id,
      title: 'Call Jane',
      dueAt: new Date(Date.now() + 60_000),
    })

    expect(await enqueueDueFollowUpReminders({})).toBe(1)
    expect(await enqueueDueFollowUpReminders({})).toBe(0)
    expect(
      await client.communicationDelivery.count({
        where: { domainId: domain.id, eventType: 'FOLLOW_UP_REMINDER' },
      })
    ).toBe(1)
  })

  it('claims disjoint rows under concurrent workers and recovers crashed workers', async () => {
    const domain = await setupDomain()
    const { lead } = await setupLead(domain.id)
    for (let i = 0; i < 3; i++) {
      await enqueueTestDelivery({ domainId: domain.id, leadId: lead.id, key: `claim:${i}` })
    }

    const [a, b] = await Promise.all([
      claimDeliveries({ channel: 'EMAIL', limit: 2 }),
      claimDeliveries({ channel: 'EMAIL', limit: 2 }),
    ])
    expect([...a, ...b]).toHaveLength(3)
    expect(new Set([...a, ...b]).size).toBe(3)

    // A third claim cannot take the two rows currently leased by worker A.
    const c = await claimDeliveries({ channel: 'EMAIL', limit: 2 })
    expect(c).toEqual([])

    // Age the leases: a crashed worker's rows become claimable again.
    await client.$executeRaw`UPDATE "CommunicationDelivery" SET "updatedAt" = (NOW() AT TIME ZONE 'UTC') - INTERVAL '10 minutes'`
    const recovered = await claimDeliveries({ channel: 'EMAIL', limit: 5 })
    expect(recovered).toHaveLength(3)
    const attempts = await client.communicationDelivery.findMany({ select: { attempts: true } })
    expect(attempts.every((row) => row.attempts === 2)).toBe(true)
  })

  it('records provider acceptance without claiming final delivery, and marks business side effects', async () => {
    const domain = await setupDomain()
    const { lead, room } = await setupLead(domain.id)
    await enqueueTestDelivery({ domainId: domain.id, leadId: lead.id, roomId: room.id, key: 'send-success' })

    ;(vi.mocked(sendMail) as any).mockImplementation(async ({ subject }: { subject: string }) => ({
      messageId: `smtp-${subject.length}`,
    }))
    const result = await processPendingDeliveries({
      channel: 'EMAIL',
      sender: async () => ({ status: 'ACCEPTED', providerMessageId: 'wamid.success' }),
    })
    expect(result.sent).toBe(1)

    const delivery = await client.communicationDelivery.findUniqueOrThrow({
      where: { idempotencyKey: 'send-success' },
    })
    expect(delivery.status).toBe('SENT')
    expect(delivery.providerMessageId).toBe('wamid.success')
    expect(delivery.sentAt).toBeTruthy()
    expect((await client.chatRoom.findUniqueOrThrow({ where: { id: room.id } })).leadNotifiedAt).toBeTruthy()
    expect(lead.id).toBeTruthy()
  })

  it('schedules bounded retries for transient failures and stops on permanent failures', async () => {
    const domain = await setupDomain()
    const { lead } = await setupLead(domain.id)
    await enqueueTestDelivery({ domainId: domain.id, leadId: lead.id, key: 'retry-transient' })
    await enqueueTestDelivery({
      domainId: domain.id,
      leadId: lead.id,
      key: 'permanent',
      recipient: 'invalid-recipient@example.com',
    })

    const transient = async () =>
      processPendingDeliveries({
        channel: 'EMAIL',
        sender: async ({ recipient }) =>
          recipient === 'invalid-recipient@example.com'
            ? { status: 'FAILED' as const, retryable: false, error: 'EENVELOPE invalid' }
            : { status: 'FAILED' as const, retryable: true, error: 'ETIMEDOUT temporary' },
      })

    const first = await transient()
    expect(first.retried).toBeGreaterThanOrEqual(1)
    let row = await client.communicationDelivery.findUniqueOrThrow({
      where: { idempotencyKey: 'retry-transient' },
    })
    expect(row.status).toBe('PENDING')
    expect(row.nextAttemptAt).toBeTruthy()

    for (let i = 1; i < MAX_DELIVERY_ATTEMPTS; i++) {
      await client.communicationDelivery.update({
        where: { idempotencyKey: 'retry-transient' },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      })
      await transient()
    }
    row = await client.communicationDelivery.findUniqueOrThrow({
      where: { idempotencyKey: 'retry-transient' },
    })
    expect(row.status).toBe('FAILED')
    expect(row.attempts).toBe(MAX_DELIVERY_ATTEMPTS)

    const permanent = await client.communicationDelivery.findUniqueOrThrow({
      where: { idempotencyKey: 'permanent' },
    })
    expect(permanent.status).toBe('FAILED')
    expect(permanent.lastError).toBeTruthy()

    const owner = await seedUser({ email: `${uid()}@example.com` })
    await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
    setClerk(owner.clerkId)
    // Retry only resets failed rows; accepted rows are never resent.
    const retried = await onRetryCommunicationDelivery(permanent.id)
    expect(retried.ok).toBe(true)
    expect((await client.communicationDelivery.findUniqueOrThrow({ where: { id: permanent.id } })).status).toBe('PENDING')
  })

  it('enforces tenant isolation on communication reads and retries', async () => {
    const domain = await setupDomain()
    const owner = await seedUser({ email: `${uid()}@example.com` })
    await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
    const { lead } = await setupLead(domain.id)
    await enqueueTestDelivery({ domainId: domain.id, leadId: lead.id, key: 'isolated' })

    const other = await seedDomain()
    const otherUser = await seedUser({ email: `${uid()}@example.com` })
    await seedDomainMember({ domainId: other.id, userId: otherUser.id, role: 'OWNER' })
    setClerk(otherUser.clerkId)

    const read = await onGetLeadCommunications(lead.id)
    expect(read.ok).toBe(false)
    expect((read as any).error).toBe('FORBIDDEN')
    const delivery = await client.communicationDelivery.findUniqueOrThrow({
      where: { idempotencyKey: 'isolated' },
    })
    await client.communicationDelivery.update({
      where: { id: delivery.id },
      data: { status: 'FAILED' },
    })
    const retry = await onRetryCommunicationDelivery(delivery.id)
    expect(retry.ok).toBe(false)
    expect((retry as any).error).toBe('FORBIDDEN')
    expect(owner.id).toBeTruthy()
  })
})
