import 'server-only'
import crypto from 'crypto'
import type { LeadConversionEventType, LeadStatus, Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { buildDemoPlan, DEMO_DOMAIN_NAME, type DemoPlan } from '@/lib/demo-seed'
import { ensureOwnerWorkspace } from '@/server/workspaces'

const uuid = () => crypto.randomUUID()

const STAGE_EVENT: Partial<Record<LeadStatus, LeadConversionEventType>> = {
  QUALIFIED: 'LEAD_QUALIFIED',
  SITE_VISIT_SCHEDULED: 'SITE_VISIT_SCHEDULED',
  SITE_VISIT_COMPLETED: 'SITE_VISIT_COMPLETED',
  CONVERTED: 'LEAD_CONVERTED',
  LOST: 'LEAD_LOST',
}

/** Mon–Sat 10:00–19:00, matching the office hours in the sample answers. */
const DEMO_HOURS = [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 600, endMinute: 1140 }))

export type DemoOwner = { id: string; fullname: string }

export type DemoResult =
  | { created: false; domainId: string }
  | { created: true; domainId: string; counts: Record<'projects' | 'units' | 'answers' | 'conversations' | 'leads' | 'followUps' | 'visits' | 'paymentPlans', number> }

/** The owner's demo website, if they already have one. */
export async function findDemoDomain(ownerId: string): Promise<string | null> {
  const domain = await client.domain.findFirst({
    where: { name: DEMO_DOMAIN_NAME, members: { some: { userId: ownerId, role: 'OWNER' } } },
    select: { id: true },
  })
  return domain?.id ?? null
}

/**
 * Adds the sample website to the owner's workspace (creating a trial workspace
 * if they have none) in one transaction. Safe to re-run: an existing demo
 * website is left alone unless `reset`, which deletes it (everything under it
 * cascades) and builds it again. Never touches the owner's other websites.
 */
export async function seedDemo(owner: DemoOwner, options: { now?: Date; reset?: boolean } = {}): Promise<DemoResult> {
  const now = options.now ?? new Date()
  const existing = await findDemoDomain(owner.id)
  if (existing && !options.reset) return { created: false, domainId: existing }

  const plan = buildDemoPlan(now)
  return client.$transaction(
    async (tx) => {
      if (existing) await tx.domain.delete({ where: { id: existing } })
      return writePlan(tx, owner, plan, now)
    },
    { timeout: 60_000, maxWait: 10_000 }
  )
}

async function writePlan(tx: Prisma.TransactionClient, owner: DemoOwner, plan: DemoPlan, now: Date): Promise<DemoResult> {
  const workspaceId = await ensureOwnerWorkspace(tx, owner, { now })
  const domainId = uuid()
  const widgetChannelId = uuid()
  const publicKey = crypto.randomBytes(18).toString('hex')

  await tx.domain.create({
    data: {
      id: domainId,
      workspace: { connect: { id: workspaceId } },
      name: plan.domainName,
      publicKey,
      timezone: plan.timezone,
      allowedOrigins: ['http://localhost:3000'],
      availabilityConfigured: true,
      channels: { create: { id: widgetChannelId, workspace: { connect: { id: workspaceId } }, type: 'WIDGET', name: plan.domainName, externalId: publicKey } },
      members: { create: { userId: owner.id, role: 'OWNER' } },
      chatBot: { create: { botName: 'Demo Realty', welcomeMessage: plan.welcomeMessage } },
      availabilityRules: { create: DEMO_HOURS },
    },
  })

  // Catalogue
  const projectIds = new Map<string, string>()
  for (const p of plan.projects) projectIds.set(p.key, uuid())
  await tx.realEstateProject.createMany({
    data: plan.projects.map((p) => ({
      id: projectIds.get(p.key)!,
      domainId,
      name: p.name,
      slug: p.slug,
      type: p.type,
      status: p.status,
      city: p.city,
      location: p.location,
      priceFrom: p.priceFrom,
      currency: 'PKR',
      description: p.description,
      aliases: p.aliases,
    })),
  })
  await tx.knowledgeItem.createMany({
    data: plan.knowledge.map((k) => ({ domainId, projectId: k.project ? projectIds.get(k.project)! : null, category: k.category, title: k.title, content: k.content })),
  })
  await tx.flowStep.createMany({
    data: plan.flow.map((s, i) => ({
      domainId,
      position: i + 1,
      key: s.key,
      type: s.type,
      prompt: s.prompt,
      options: s.options as Prisma.InputJsonValue,
      required: s.required,
      mapsTo: s.mapsTo,
      qualificationField: s.qualificationField,
    })),
  })

  // People: customer → room → messages → lead and everything on it.
  const customers: Prisma.CustomerCreateManyInput[] = []
  const rooms: Prisma.ChatRoomCreateManyInput[] = []
  const messages: Prisma.ChatMessageCreateManyInput[] = []
  const qualifications: Prisma.LeadQualificationCreateManyInput[] = []
  const leads: Prisma.LeadCreateManyInput[] = []
  const history: Prisma.LeadStageHistoryCreateManyInput[] = []
  const activities: Prisma.LeadActivityCreateManyInput[] = []
  const events: Prisma.LeadConversionEventCreateManyInput[] = []
  const followUps: Prisma.LeadFollowUpCreateManyInput[] = []
  const bookings: Prisma.BookingCreateManyInput[] = []
  const paymentPlans: Prisma.PaymentPlanCreateManyInput[] = []
  const leadIds = new Map<string, string>()

  for (const p of plan.people) {
    const customerId = uuid()
    const roomId = uuid()
    const projectId = p.project ? projectIds.get(p.project)! : null
    customers.push({ id: customerId, domainId, name: p.name, phone: p.phone, email: p.email, consentAt: p.startedAt, createdAt: p.startedAt })
    rooms.push({
      id: roomId,
      domainId,
      customerId,
      projectId,
      status: p.roomStatus,
      channel: p.channel,
      channelId: p.channel === 'WIDGET' ? widgetChannelId : null,
      externalThreadId: p.channel === 'WHATSAPP' ? p.phone?.replace(/\D/g, '') ?? null : null,
      assignedToUserId: p.roomStatus === 'LIVE' || p.stages.length > 1 ? owner.id : null,
      consentAt: p.startedAt,
      flowCompletedAt: p.stages.length ? p.startedAt : null,
      handoffRequestedAt: p.roomStatus === 'WAITING_AGENT' ? p.lastActivityAt : null,
      lastActivityAt: p.lastActivityAt,
      createdAt: p.startedAt,
    })
    events.push({ domainId, roomId, projectId, eventType: 'CONVERSATION_STARTED', dedupeKey: `room_started:${roomId}`, occurredAt: p.startedAt })
    p.messages.forEach((m, i) => {
      const isLast = i === p.messages.length - 1
      messages.push({
        chatRoomId: roomId,
        message: m.text,
        senderType: m.from,
        senderUserId: m.from === 'AGENT' ? owner.id : null,
        seen: !(p.unread && m.from === 'VISITOR' && (isLast || p.messages.slice(i + 1).every((n) => n.from === 'VISITOR'))),
        createdAt: m.at,
      })
    })
    if (p.qualification) qualifications.push({ roomId, domainId, ...p.qualification, status: 'QUALIFIED', createdAt: p.startedAt })

    if (!p.stages.length) {
      for (const b of p.bookings) bookings.push(bookingRow(domainId, customerId, owner.id, p, b))
      continue
    }
    const leadId = uuid()
    leadIds.set(p.key, leadId)
    const final = p.stages[p.stages.length - 1]
    leads.push({
      id: leadId,
      domainId,
      customerId,
      roomId,
      projectId,
      status: final.status,
      assignedToUserId: owner.id,
      lostReason: p.lostReason ?? null,
      convertedAt: final.status === 'CONVERTED' ? final.at : null,
      createdAt: p.startedAt,
      updatedAt: final.at,
    })
    activities.push({ domainId, leadId, type: 'LEAD_CREATED', metadata: { roomId }, createdAt: p.startedAt })
    events.push({ domainId, leadId, roomId, projectId, eventType: 'LEAD_CAPTURED', dedupeKey: `lead_captured:${leadId}`, occurredAt: p.startedAt })
    p.stages.forEach((s, i) => {
      const historyId = uuid()
      const from = i === 0 ? null : p.stages[i - 1].status
      history.push({ id: historyId, leadId, domainId, fromStatus: from, toStatus: s.status, changedById: i === 0 ? null : owner.id, note: s.status === 'LOST' ? (p.lostReason ?? null) : null, createdAt: s.at })
      if (from) {
        activities.push({ domainId, leadId, actorUserId: owner.id, type: 'STATUS_CHANGED', note: s.status === 'LOST' ? (p.lostReason ?? null) : null, metadata: { fromStatus: from, toStatus: s.status }, createdAt: s.at })
      }
      const eventType = STAGE_EVENT[s.status]
      if (eventType) events.push({ domainId, leadId, roomId, projectId, eventType, dedupeKey: `stage:${historyId}`, occurredAt: s.at })
    })
    for (const f of p.followUps) {
      const id = uuid()
      followUps.push({ id, domainId, leadId, assignedToUserId: owner.id, title: f.title, dueAt: f.dueAt, status: f.status, completedAt: f.status === 'COMPLETED' ? f.dueAt : null, createdAt: p.startedAt })
      activities.push({ domainId, leadId, actorUserId: owner.id, type: 'FOLLOW_UP_CREATED', note: f.title, metadata: { followUpId: id }, createdAt: p.startedAt })
    }
    for (const b of p.bookings) bookings.push(bookingRow(domainId, customerId, owner.id, p, b))
    if (p.paymentPlan) {
      const pp = p.paymentPlan
      paymentPlans.push({
        domainId,
        leadId,
        projectId,
        createdByUserId: owner.id,
        token: crypto.randomBytes(16).toString('base64url'),
        title: pp.title,
        unitDetails: pp.unitDetails,
        totalPrice: BigInt(pp.totalPrice),
        installments: pp.installments as Prisma.InputJsonValue,
        note: 'Special price valid for this week only.',
        validUntil: new Date(now.getTime() + 7 * 86_400_000),
        viewCount: pp.views,
        firstViewedAt: pp.firstViewedAt,
        lastViewedAt: pp.lastViewedAt,
        viewLoggedAt: pp.lastViewedAt,
        createdAt: new Date(pp.firstViewedAt.getTime() - 3_600_000),
      })
      activities.push({ domainId, leadId, actorUserId: owner.id, type: 'PAYMENT_PLAN_CREATED', note: pp.title, createdAt: new Date(pp.firstViewedAt.getTime() - 3_600_000) })
      activities.push({ domainId, leadId, type: 'PAYMENT_PLAN_VIEWED', note: `Opened ${pp.views} times`, createdAt: pp.lastViewedAt })
    }
  }

  await tx.customer.createMany({ data: customers })
  await tx.chatRoom.createMany({ data: rooms })
  await tx.chatMessage.createMany({ data: messages })
  await tx.leadQualification.createMany({ data: qualifications })
  await tx.lead.createMany({ data: leads })
  await tx.leadStageHistory.createMany({ data: history })
  await tx.leadActivity.createMany({ data: activities })
  await tx.leadConversionEvent.createMany({ data: events, skipDuplicates: true })
  await tx.leadFollowUp.createMany({ data: followUps })
  await tx.booking.createMany({ data: bookings })
  await tx.paymentPlan.createMany({ data: paymentPlans })

  // Units last: holds and sales point at leads.
  const units = plan.projects.flatMap((p) =>
    p.units.map((u) => ({
      domainId,
      projectId: projectIds.get(p.key)!,
      code: u.code,
      kind: u.kind,
      bedrooms: u.bedrooms,
      size: u.size,
      floor: u.floor,
      block: u.block,
      price: BigInt(u.price),
      status: u.soldTo ? ('SOLD' as const) : u.heldFor ? ('ON_HOLD' as const) : ('AVAILABLE' as const),
      heldForLeadId: u.heldFor ? leadIds.get(u.heldFor)! : null,
      heldUntil: u.heldFor ? new Date(now.getTime() + (u.heldHours ?? 24) * 3_600_000) : null,
      soldToLeadId: u.soldTo ? leadIds.get(u.soldTo)! : null,
      soldAt: u.soldTo ? (plan.people.find((x) => x.key === u.soldTo)?.stages.at(-1)?.at ?? now) : null,
    }))
  )
  await tx.propertyUnit.createMany({ data: units })

  return {
    created: true,
    domainId,
    counts: {
      projects: plan.projects.length,
      units: units.length,
      answers: plan.knowledge.length,
      conversations: rooms.length,
      leads: leads.length,
      followUps: followUps.length,
      visits: bookings.length,
      paymentPlans: paymentPlans.length,
    },
  }
}

function bookingRow(
  domainId: string,
  customerId: string,
  ownerId: string,
  p: DemoPlan['people'][number],
  b: DemoPlan['people'][number]['bookings'][number]
): Prisma.BookingCreateManyInput {
  return {
    domainId,
    customerId,
    assignedToUserId: ownerId,
    startsAt: b.startsAt,
    endsAt: new Date(b.startsAt.getTime() + 60 * 60_000),
    status: b.status,
    name: p.name,
    email: p.email,
    phone: p.phone,
    notes: b.notes ?? null,
    visitorTimezone: 'Asia/Karachi',
    cancelledAt: b.status === 'CANCELLED' ? b.startsAt : null,
    createdAt: p.startedAt,
  }
}
