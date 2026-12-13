import { client } from '@/lib/prisma'
import { hashToken } from '@/lib/session'

export type SeedUser = { id: string; clerkId: string; fullname: string; email?: string | null }
export type SeedDomain = { id: string; name: string; publicKey: string }
export type SeedMember = { id: string; domainId: string; userId: string; role: 'OWNER' | 'AGENT' }
export type SeedCustomer = { id: string; domainId: string; email?: string; name?: string; phone?: string }
export type SeedRoom = {
  id: string
  domainId: string
  customerId: string
  status: 'BOT' | 'WAITING_AGENT' | 'LIVE' | 'CLOSED'
  currentStepKey?: string | null
  projectId?: string | null
  sessionTokenHash?: string | null
  assignedToUserId?: string | null
  lastActivityAt?: Date
  consentAt?: Date | null
  flowCompletedAt?: Date | null
}

const created: Array<{ model: string; where: Record<string, unknown> }> = []

export function uid(): string {
  return crypto.randomUUID()
}

export async function seedDomain(input?: { id?: string; name?: string; publicKey?: string }): Promise<SeedDomain> {
  const id = input?.id ?? uid()
  const workspaceId = uid()
  const publicKey = input?.publicKey ?? uid()
  const name = input?.name ?? 'Test Domain'
  const domain = await client.domain.create({
    data: {
      id,
      name,
      publicKey,
      workspace: { create: { id: workspaceId, name: `${name} workspace`, slug: `ws-${workspaceId}` } },
      channels: {
        create: { workspace: { connect: { id: workspaceId } }, type: 'WIDGET', name, externalId: publicKey },
      },
    },
  })
  // Pushed before the domain so the reverse-order cleanup deletes it last.
  created.push({ model: 'workspace', where: { id: workspaceId } })
  created.push({ model: 'domain', where: { id } })
  return { id: domain.id, name: domain.name, publicKey: domain.publicKey }
}

export async function seedUser(input?: { id?: string; clerkId?: string; fullname?: string; email?: string }): Promise<SeedUser> {
  const id = input?.id ?? uid()
  const clerkId = input?.clerkId ?? `clerk-${id}`
  const user = await client.user.create({
    data: { id, clerkId, fullname: input?.fullname ?? 'Test User', email: input?.email, type: 'owner' },
  })
  created.push({ model: 'user', where: { id } })
  return { id: user.id, clerkId: user.clerkId, fullname: user.fullname, email: user.email }
}

export async function seedDomainMember(
  input: { domainId: string; userId: string; role?: 'OWNER' | 'AGENT' },
): Promise<SeedMember> {
  const id = uid()
  const member = await client.domainMember.create({
    data: { id, domainId: input.domainId, userId: input.userId, role: input.role ?? 'AGENT' },
  })
  created.push({ model: 'domainMember', where: { id } })
  return { id: member.id, domainId: member.domainId, userId: member.userId, role: member.role }
}

export async function seedCustomer(input?: { id?: string; domainId: string; email?: string; name?: string; phone?: string }): Promise<SeedCustomer> {
  if (!input?.domainId) throw new Error('seedCustomer requires domainId')
  const id = input?.id ?? uid()
  const customer = await client.customer.create({
    data: { id, domainId: input.domainId, email: input?.email, name: input?.name, phone: input?.phone },
  })
  created.push({ model: 'customer', where: { id } })
  return { id: customer.id, domainId: customer.domainId, email: customer.email ?? undefined, name: customer.name ?? undefined, phone: customer.phone ?? undefined }
}

export async function seedRoom(input: SeedRoom): Promise<SeedRoom> {
  const room = await client.chatRoom.create({
    data: {
      id: input.id,
      domainId: input.domainId,
      customerId: input.customerId,
      status: input.status,
      currentStepKey: input.currentStepKey ?? null,
      projectId: input.projectId ?? null,
      sessionTokenHash: input.sessionTokenHash ?? null,
      assignedToUserId: input.assignedToUserId ?? null,
      lastActivityAt: input.lastActivityAt ?? new Date(),
      consentAt: input.consentAt ?? null,
      flowCompletedAt: input.flowCompletedAt ?? null,
    },
  })
  created.push({ model: 'chatRoom', where: { id: room.id } })
  return {
    id: room.id,
    domainId: room.domainId,
    customerId: room.customerId,
    status: room.status,
    currentStepKey: room.currentStepKey,
    projectId: room.projectId,
    sessionTokenHash: room.sessionTokenHash,
    assignedToUserId: room.assignedToUserId,
    lastActivityAt: room.lastActivityAt,
    consentAt: room.consentAt,
    flowCompletedAt: room.flowCompletedAt,
  }
}

export async function seedFlowStep(input: {
  domainId: string
  key: string
  position: number
  type: 'CHOICE' | 'MULTI_CHOICE' | 'TEXT' | 'NUMBER' | 'EMAIL' | 'PHONE'
  prompt: string
  options?: unknown
  required?: boolean
  mapsTo?: 'NONE' | 'NAME' | 'EMAIL' | 'PHONE'
  qualificationField?:
    | 'NONE'
    | 'PROJECT'
    | 'PROPERTY_TYPE'
    | 'BUDGET'
    | 'PURPOSE'
    | 'TIMELINE'
    | 'CONTACT_PREFERENCE'
  isActive?: boolean
}) {
  const step = await client.flowStep.create({
    data: {
      domainId: input.domainId,
      key: input.key,
      position: input.position,
      type: input.type,
      prompt: input.prompt,
      options: input.options as any,
      required: input.required ?? true,
      mapsTo: input.mapsTo ?? 'NONE',
      qualificationField: input.qualificationField ?? 'NONE',
      isActive: input.isActive ?? true,
    },
  })
  created.push({ model: 'flowStep', where: { id: step.id } })
  return step
}

export async function seedBooking(input: {
  domainId: string
  customerId?: string
  startsAt: Date
  endsAt: Date
  status?: 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW'
  email?: string
  name?: string
}) {
  const booking = await client.booking.create({
    data: {
      domainId: input.domainId,
      customerId: input.customerId ?? null,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      status: input.status ?? 'CONFIRMED',
      email: input.email ?? null,
      name: input.name ?? null,
    },
  })
  created.push({ model: 'booking', where: { id: booking.id } })
  return booking
}

export async function seedVisitorSession(token: string, roomId: string): Promise<void> {
  await client.chatRoom.update({
    where: { id: roomId },
    data: { sessionTokenHash: hashToken(token) },
  })
}

export async function seedProject(input: {
  domainId: string
  name?: string
  slug?: string
  type?: 'RESIDENTIAL' | 'COMMERCIAL' | 'MIXED_USE' | 'LAND'
  status?: 'DRAFT' | 'ACTIVE' | 'ARCHIVED'
  isPublic?: boolean
  aliases?: string[]
  description?: string
}) {
  const project = await client.realEstateProject.create({
    data: {
      domainId: input.domainId,
      name: input.name ?? 'Test Project',
      slug: input.slug ?? `project-${uid().slice(0, 8)}`,
      type: input.type ?? 'RESIDENTIAL',
      status: input.status ?? 'ACTIVE',
      isPublic: input.isPublic ?? true,
      aliases: input.aliases ?? [],
      description: input.description ?? null,
    },
  })
  created.push({ model: 'realEstateProject', where: { id: project.id } })
  return project
}

export async function seedLead(input: {
  domainId: string
  customerId: string
  roomId: string
  projectId?: string | null
  status?: 'NEW' | 'CONTACTED' | 'QUALIFIED' | 'SITE_VISIT_SCHEDULED' | 'SITE_VISIT_COMPLETED' | 'NEGOTIATION' | 'CONVERTED' | 'LOST'
  assignedToUserId?: string | null
}) {
  const lead = await client.lead.create({
    data: {
      id: uid(),
      domainId: input.domainId,
      customerId: input.customerId,
      roomId: input.roomId,
      projectId: input.projectId ?? null,
      status: input.status ?? 'NEW',
      assignedToUserId: input.assignedToUserId ?? null,
    },
  })
  created.push({ model: 'lead', where: { id: lead.id } })
  return lead
}

export async function seedFollowUp(input: {
  domainId: string
  leadId: string
  assignedToUserId: string
  title?: string
  description?: string | null
  dueAt: Date
  status?: 'PENDING' | 'COMPLETED' | 'CANCELLED'
}) {
  const followUp = await client.leadFollowUp.create({
    data: {
      id: uid(),
      domainId: input.domainId,
      leadId: input.leadId,
      assignedToUserId: input.assignedToUserId,
      title: input.title ?? 'Follow up',
      description: input.description ?? null,
      dueAt: input.dueAt,
      status: input.status ?? 'PENDING',
    },
  })
  created.push({ model: 'leadFollowUp', where: { id: followUp.id } })
  return followUp
}

export async function seedKnowledgeItem(input: {
  domainId: string
  projectId?: string | null
  title?: string
  content?: string
  isActive?: boolean
}) {
  const item = await client.knowledgeItem.create({
    data: {
      id: uid(),
      domainId: input.domainId,
      projectId: input.projectId ?? null,
      title: input.title ?? 'Test item',
      content: input.content ?? 'Test content',
      isActive: input.isActive ?? true,
    },
  })
  created.push({ model: 'knowledgeItem', where: { id: item.id } })
  return item
}

export async function cleanup(): Promise<void> {
  // Reverse order to respect foreign keys
  for (const entry of created.slice().reverse()) {
    try {
      await (client as any)[entry.model].delete({ where: entry.where as any })
    } catch {
      // Already gone or FK-protected; best effort
    }
  }
  created.length = 0
}

export async function countAiMessages(chatRoomId: string): Promise<number> {
  return client.chatMessage.count({ where: { chatRoomId, senderType: 'BOT' } })
}

export async function countAgentMessages(chatRoomId: string): Promise<number> {
  return client.chatMessage.count({ where: { chatRoomId, senderType: 'AGENT' } })
}

export async function getRoom(chatRoomId: string) {
  return client.chatRoom.findUnique({ where: { id: chatRoomId } })
}

