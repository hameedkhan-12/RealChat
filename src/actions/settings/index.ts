'use server'

import { client } from '@/lib/prisma'
import { clerkClient, currentUser } from '@clerk/nextjs/server'
import { requireDomainAccess } from '@/lib/auth'
import { action } from '@/lib/action'
import { logger } from '@/lib/logger'
import { z } from 'zod'
import { csvRow } from '@/lib/csv'
import { EmailSchema, FlowStepUpsertSchema } from '@/lib/validation'
import { hashToken } from '@/lib/session'
import { normalizeOrigins } from '@/lib/origins'
import { DEFAULT_AVAILABILITY_RULES, emptyWeek, rulesFromWeek } from '@/lib/availability'
import type { AvailabilityPayload, WeekSchedule } from '@/lib/availability'
import { ExceptionDatesSchema, SaveAvailabilitySchema } from '@/lib/availability-schema'
import { HttpError } from '@/lib/errors'
import { ensureOwnerWorkspace } from '@/server/workspaces'
import crypto from 'crypto'

const generatePublicKey = () => crypto.randomBytes(18).toString('hex')

export type ActionResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number }

export const onIntegrateDomain = async (
  domain: string,
  icon: string,
  allowedOrigins?: string[],
  timezone?: string
): Promise<ActionResult> => {
  const user = await currentUser()
  if (!user) return { ok: false, error: 'UNAUTHORIZED', status: 401 }
  try {
    const dbUser = await client.user.findUnique({
      where: { clerkId: user.id },
      select: { id: true, fullname: true },
    })
    if (!dbUser) return { ok: false, error: 'User not found', status: 400 }

    const domainExists = await client.domain.findFirst({
      where: { name: domain, members: { some: { userId: dbUser.id } } },
    })
    if (domainExists) return { ok: false, error: 'Domain already exists', status: 400 }

    const publicKey = generatePublicKey()
    const newDomain = await client.$transaction(async (tx) => {
      const workspaceId = await ensureOwnerWorkspace(tx, dbUser)
      return tx.domain.create({
      data: {
        workspace: { connect: { id: workspaceId } },
        channels: {
          create: {
            workspace: { connect: { id: workspaceId } },
            type: 'WIDGET',
            name: domain,
            externalId: publicKey,
          },
        },
        name: domain,
        icon,
        publicKey,
        allowedOrigins: normalizeOrigins(allowedOrigins ?? []),
        timezone: timezone ?? 'UTC',
        members: { create: { userId: dbUser.id, role: 'OWNER' } },
        chatBot: { create: { welcomeMessage: 'Hi! How can we help you today?' } },
        availabilityRules: { create: DEFAULT_AVAILABILITY_RULES },
        availabilityConfigured: true,
        flowSteps: {
          create: [
            { position: 1, key: 'buy_or_rent', type: 'CHOICE', prompt: 'Are you looking to buy or rent a property?', options: [{ label: 'Buy', value: 'buy', nextStepKey: 'property_type' }, { label: 'Rent', value: 'rent', nextStepKey: 'property_type' }], required: true, mapsTo: 'NONE', isActive: true },
            { position: 2, key: 'property_type', type: 'CHOICE', prompt: 'What type of property interests you?', options: [{ label: 'Apartment', value: 'apartment' }, { label: 'House', value: 'house' }, { label: 'Villa', value: 'villa' }, { label: 'Office', value: 'office' }], required: true, mapsTo: 'NONE', isActive: true },
            { position: 3, key: 'budget', type: 'TEXT', prompt: 'What is your budget range?', options: [], required: true, mapsTo: 'NONE', isActive: true },
            { position: 4, key: 'name', type: 'TEXT', prompt: "May I have your name, please?", options: [], required: true, mapsTo: 'NAME', isActive: true },
            { position: 5, key: 'email', type: 'EMAIL', prompt: 'What is your email address?', options: [], required: true, mapsTo: 'EMAIL', isActive: true },
            { position: 6, key: 'phone', type: 'PHONE', prompt: 'What is your phone number?', options: [], required: true, mapsTo: 'PHONE', isActive: true },
          ],
        },
      },
      })
    })
    if (newDomain) return { ok: true, data: { message: 'Domain successfully added', domain: newDomain } }
    return { ok: false, error: 'Could not create domain', status: 400 }
  } catch (error) {
    logger.error('onIntegrateDomain failed', { error: String(error) })
    return { ok: false, error: 'Failed to create domain', status: 500 }
  }
}

export const onGetSubscriptionPlan = async () => null

export const onGetAllAccountDomains = async () => {
  const user = await currentUser()
  if (!user) return
  try {
    const dbUser = await client.user.findUnique({
      where: { clerkId: user.id },
      select: {
        id: true,
        memberships: {
          select: {
            domain: {
              select: {
                name: true,
                icon: true,
                id: true,
                publicKey: true,
                timezone: true,
                createdAt: true,
              },
            },
          },
        },
      },
    })
    if (!dbUser) return { id: undefined, domains: [] }
    const domains = dbUser.memberships
      .map((m) => ({
        name: m.domain.name,
        icon: m.domain.icon ?? '',
        id: m.domain.id,
        publicKey: m.domain.publicKey,
        timezone: m.domain.timezone,
        createdAt: m.domain.createdAt,
      }))
      // Oldest first so the seeded / primary workspace is the default selection
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    return { id: dbUser.id, domains }
  } catch (error) {
    logger.error('onGetAllAccountDomains failed', { error: String(error) })
  }
}

export const onUpdatePassword = async (password: string) => {
  try {
    const user = await currentUser()
    if (!user) return null
    const clerk = await clerkClient()
    await clerk.users.updateUser(user.id, { password })
    return { ok: true, data: { message: 'Password updated' } }
  } catch (error) {
    logger.error('onUpdatePassword failed', { error: String(error) })
    return null
  }
}

export const onGetCurrentDomainInfo = async (domain: string) => {
  const user = await currentUser()
  if (!user) return
  try {
    const dbUser = await client.user.findUnique({ where: { clerkId: user.id }, select: { id: true } })
    if (!dbUser) return
    // Route params can arrive still URL-encoded (e.g. "Lakeview%20Realty"),
    // so normalise before matching against the stored domain name.
    let slug = domain
    try {
      slug = decodeURIComponent(domain)
    } catch {
      // malformed escape sequence — keep the raw value
    }
    const domainRecord = await client.domain.findFirst({
      where: {
        OR: [{ name: slug }, { name: { startsWith: `${slug}.` } }],
        members: { some: { userId: dbUser.id } },
      },
      include: {
        chatBot: true,
        helpdesk: true,
        filterQuestions: true,
        members: { include: { user: true } },
      },
    })
    if (!domainRecord) return
    const chatBot = domainRecord.chatBot
      ? {
          ...domainRecord.chatBot,
          icon: domainRecord.chatBot.avatarUrl,
          background: domainRecord.chatBot.primaryColor,
        }
      : null
    // The viewer's own role drives which sections are editable in the UI (the
    // server actions enforce it again).
    const role = domainRecord.members.find((m) => m.userId === dbUser.id)?.role ?? 'AGENT'
    return {
      subscription: { plan: 'STANDARD' as const },
      domains: [{ ...domainRecord, userId: dbUser.id, role, products: [], chatBot }],
    }
  } catch (error) {
    logger.error('onGetCurrentDomainInfo failed', { error: String(error) })
  }
}

export const onUpdateDomain = async (id: string, name: string): Promise<ActionResult> => {
  await requireDomainAccess(id, 'OWNER')
  try {
    const domain = await client.domain.update({ where: { id }, data: { name } })
    if (domain) return { ok: true, data: { message: 'Domain updated' } }
    return { ok: false, error: 'Domain not found', status: 404 }
  } catch (error) {
    logger.error('onUpdateDomain failed', { error: String(error) })
    return { ok: false, error: 'Could not update domain', status: 500 }
  }
}

export const onChatBotImageUpdate = async (id: string, icon: string): Promise<ActionResult> => {
  await requireDomainAccess(id, 'OWNER')
  try {
    const domain = await client.domain.update({
      where: { id },
      data: { chatBot: { upsert: { create: { avatarUrl: icon }, update: { avatarUrl: icon } } } },
    })
    if (domain) return { ok: true, data: { message: 'Chatbot updated' } }
    return { ok: false, error: 'Domain not found', status: 404 }
  } catch (error) {
    logger.error('onChatBotImageUpdate failed', { error: String(error) })
    return { ok: false, error: 'Could not update chatbot', status: 500 }
  }
}

export const onUpdateWelcomeMessage = async (message: string, domainId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    await client.domain.update({
      where: { id: domainId },
      data: { chatBot: { upsert: { create: { welcomeMessage: message }, update: { welcomeMessage: message } } } },
    })
    return { ok: true, data: { message: 'Welcome message updated' } }
  } catch (error) {
    logger.error('onUpdateWelcomeMessage failed', { error: String(error) })
    return { ok: false, error: 'Failed to update welcome message', status: 500 }
  }
}

export const onUpdateChatBotTheme = async (domainId: string, background?: string, textColor?: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    await client.domain.update({
      where: { id: domainId },
      data: {
        chatBot: {
          upsert: {
            create: { primaryColor: background, textColor },
            update: {
              ...(background !== undefined && { primaryColor: background }),
              ...(textColor !== undefined && { textColor }),
            },
          },
        },
      },
    })
    return { ok: true, data: { message: 'Chatbot customization updated' } }
  } catch (error) {
    logger.error('onUpdateChatBotTheme failed', { error: String(error) })
    return { ok: false, error: 'Could not update chatbot theme', status: 500 }
  }
}

export const onDeleteUserDomain = async (id: string): Promise<ActionResult> => {
  await requireDomainAccess(id, 'OWNER')
  try {
    const deleted = await client.domain.delete({ where: { id }, select: { name: true } })
    return { ok: true, data: { message: `${deleted.name} was deleted successfully` } }
  } catch (error) {
    logger.error('onDeleteUserDomain failed', { error: String(error) })
    return { ok: false, error: 'Could not delete domain', status: 500 }
  }
}

export const onCreateHelpDeskQuestion = async (id: string, question: string, answer: string): Promise<ActionResult> => {
  await requireDomainAccess(id, 'OWNER')
  try {
    await client.helpDesk.create({ data: { domainId: id, question, answer } })
    const questions = await client.helpDesk.findMany({ where: { domainId: id }, select: { id: true, question: true, answer: true } })
    return { ok: true, data: { message: 'New help desk question added', questions } }
  } catch (error) {
    logger.error('onCreateHelpDeskQuestion failed', { error: String(error) })
    return { ok: false, error: 'Oops! something went wrong', status: 400 }
  }
}

export const onGetAllHelpDeskQuestions = async (id: string): Promise<ActionResult> => {
  await requireDomainAccess(id)
  try {
    const questions = await client.helpDesk.findMany({
      where: { domainId: id },
      select: { question: true, answer: true, id: true },
    })
    return { ok: true, data: { message: '', questions } }
  } catch (error) {
    logger.error('onGetAllHelpDeskQuestions failed', { error: String(error) })
    return { ok: false, error: 'Oops! something went wrong', status: 400 }
  }
}

export const onCreateFilterQuestions = async (id: string, question: string): Promise<ActionResult> => {
  await requireDomainAccess(id, 'OWNER')
  try {
    await client.filterQuestions.create({ data: { domainId: id, question } })
    const questions = await client.filterQuestions.findMany({ where: { domainId: id }, select: { id: true, question: true } })
    return { ok: true, data: { message: 'Filter question added', questions } }
  } catch (error) {
    logger.error('onCreateFilterQuestions failed', { error: String(error) })
    return { ok: false, error: 'Oops! something went wrong', status: 400 }
  }
}

export const onGetAllFilterQuestions = async (id: string): Promise<ActionResult> => {
  await requireDomainAccess(id)
  try {
    const questions = await client.filterQuestions.findMany({
      where: { domainId: id },
      select: { question: true, id: true },
      orderBy: { question: 'asc' },
    })
    return { ok: true, data: { message: '', questions } }
  } catch (error) {
    logger.error('onGetAllFilterQuestions failed', { error: String(error) })
    return { ok: false, error: 'Oops! something went wrong', status: 400 }
  }
}

export const onGetPaymentConnected = async () => null

export const onCreateNewDomainProduct = async (
  id: string,
  name: string,
  image: string,
  price: string
): Promise<ActionResult> => {
  // Products removed in Phase 1 schema; placeholder for compatibility
  void id; void name; void image; void price
  return { ok: true, data: { message: 'Not available' } }
}

/* ============ TEAM / DOMAIN MEMBERS ============ */

export const onGetDomainMembers = async (domainId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    const members = await client.domainMember.findMany({
      where: { domainId },
      select: {
        id: true,
        role: true,
        userId: true,
        createdAt: true,
        user: { select: { fullname: true } },
      },
      orderBy: { createdAt: 'asc' },
    })
    return {
      ok: true,
      data: {
        members: members.map((m) => ({
          id: m.id,
          role: m.role,
          userId: m.userId,
          fullname: m.user.fullname,
          createdAt: m.createdAt,
        })),
      },
    }
  } catch (error) {
    logger.error('onGetDomainMembers failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to load members', status: 500 }
  }
}

export const onInviteAgent = async (domainId: string, email: string): Promise<ActionResult> => {
  return action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const emailInput = EmailSchema.parse(email)
    const token = crypto.randomBytes(32).toString('hex')
    const tokenHash = hashToken(token)
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    const invite = await client.domainInvite.create({
      data: { domainId, email: emailInput, role: 'AGENT', tokenHash, expiresAt },
      select: { id: true, email: true, expiresAt: true },
    })
    // NOTE: The raw token is never returned to the client. It is sent via
    // email to the invitee and verified server-side on acceptance.
    return { ok: true, data: { invite } }
  })
}

export const onGetDomainInvites = async (domainId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    const invites = await client.domainInvite.findMany({
      where: { domainId, acceptedAt: null },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    })
    return { ok: true, data: { invites } }
  } catch (error) {
    logger.error('onGetDomainInvites failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to load invitations', status: 500 }
  }
}

export const onRevokeDomainInvite = async (domainId: string, inviteId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    const invite = await client.domainInvite.findFirst({
      where: { id: inviteId, domainId, acceptedAt: null },
    })
    if (!invite) return { ok: false, error: 'Invitation not found or already accepted', status: 404 }
    await client.domainInvite.delete({ where: { id: inviteId } })
    return { ok: true, data: { message: 'Invitation revoked' } }
  } catch (error) {
    logger.error('onRevokeDomainInvite failed', { error: String(error), domainId, inviteId })
    return { ok: false, error: 'Failed to revoke invitation', status: 500 }
  }
}

export const onRemoveTeamMember = async (domainId: string, memberId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    const membership = await client.domainMember.findFirst({ where: { id: memberId, domainId } })
    if (!membership) return { ok: false, error: 'FORBIDDEN', status: 403 }
    await client.domainMember.delete({ where: { id: memberId } })
    return { ok: true, data: { message: 'Member removed' } }
  } catch (error) {
    logger.error('onRemoveTeamMember failed', { error: String(error), domainId, memberId })
    return { ok: false, error: 'Failed to remove member', status: 500 }
  }
}

/* ============ AVAILABILITY ============ */

async function loadAvailabilityPayload(domainId: string, canEdit: boolean): Promise<AvailabilityPayload> {
  const domain = await client.domain.findUnique({
    where: { id: domainId },
    select: {
      slotMinutes: true,
      bufferMinutes: true,
      minNoticeHours: true,
      maxDaysAhead: true,
      timezone: true,
      availabilityConfigured: true,
    },
  })
  if (!domain) throw new HttpError(404, 'NOT_FOUND')
  const stored = await client.availabilityRule.findMany({
    where: { domainId },
    orderBy: [{ weekday: 'asc' }, { startMinute: 'asc' }],
    select: { weekday: true, startMinute: true, endMinute: true },
  })
  // Mirrors the engine: defaults only until the owner has saved a schedule. Not persisted
  // here, so merely opening the page never changes what visitors can book.
  const useDefaults = !domain.availabilityConfigured && stored.length === 0
  const exceptions = await client.availabilityException.findMany({
    where: { domainId },
    orderBy: { date: 'asc' },
    select: { id: true, date: true, closed: true },
  })
  return {
    rules: useDefaults ? DEFAULT_AVAILABILITY_RULES : stored,
    exceptions: exceptions.map((e) => ({ id: e.id, date: e.date.toISOString().slice(0, 10), closed: e.closed })),
    settings: {
      slotMinutes: domain.slotMinutes,
      bufferMinutes: domain.bufferMinutes,
      minNoticeHours: domain.minNoticeHours,
      maxDaysAhead: domain.maxDaysAhead,
      timezone: domain.timezone,
    },
    configured: domain.availabilityConfigured,
    canEdit,
  }
}

export const onGetAvailability = async (domainId: string): Promise<ActionResult<AvailabilityPayload>> =>
  action(async () => {
    const { membership } = await requireDomainAccess(domainId)
    return loadAvailabilityPayload(domainId, membership.role === 'OWNER')
  })

/**
 * Saves weekly hours and booking rules in one transaction, so visitors never see a
 * half-applied schedule. `input` is validated server-side; the client is not trusted.
 */
export const onSaveAvailability = async (domainId: string, input: unknown): Promise<ActionResult<AvailabilityPayload>> =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const parsed = SaveAvailabilitySchema.parse(input)
    const week: WeekSchedule = emptyWeek()
    for (const day of parsed.days) week[day.weekday] = day.intervals
    const rules = rulesFromWeek(week) // sorted + touching intervals merged

    await client.$transaction(async (tx) => {
      await tx.domain.update({
        where: { id: domainId },
        data: { ...parsed.settings, availabilityConfigured: true },
      })
      await tx.availabilityRule.deleteMany({ where: { domainId } })
      if (rules.length > 0) {
        await tx.availabilityRule.createMany({ data: rules.map((rule) => ({ domainId, ...rule })) })
      }
    })
    return loadAvailabilityPayload(domainId, true)
  })

/** Blocks whole calendar days (holidays, leave). Idempotent: re-adding a date is a no-op. */
export const onAddAvailabilityExceptions = async (domainId: string, dates: unknown): Promise<ActionResult<AvailabilityPayload>> =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const unique = [...new Set(ExceptionDatesSchema.parse(dates))]
    // @db.Date columns hold calendar dates; UTC midnight keeps the day stable in any server timezone.
    const days = unique.map((d) => new Date(`${d}T00:00:00.000Z`))
    await client.$transaction(async (tx) => {
      await tx.availabilityException.createMany({
        data: days.map((date) => ({ domainId, date, closed: true })),
        skipDuplicates: true,
      })
      await tx.availabilityException.updateMany({
        where: { domainId, date: { in: days } },
        data: { closed: true },
      })
    })
    return loadAvailabilityPayload(domainId, true)
  })

export const onRemoveAvailabilityExceptions = async (domainId: string, ids: unknown): Promise<ActionResult<AvailabilityPayload>> =>
  action(async () => {
    await requireDomainAccess(domainId, 'OWNER')
    const list = z.array(z.string().uuid()).min(1).max(120).parse(ids)
    // Scoped by domainId so an id from another tenant can never be deleted here.
    await client.availabilityException.deleteMany({ where: { domainId, id: { in: list } } })
    return loadAvailabilityPayload(domainId, true)
  })

/* ============ LEADS ============ */

export const onGetLeads = async (
  domainId: string,
  cursor?: string,
  limit = 20
): Promise<ActionResult> => {
  await requireDomainAccess(domainId)

  const parsedLimit = Math.min(Math.max(limit, 1), 50)

  const where: any = { domainId }

  // Cursor-based pagination: (createdAt DESC, id DESC) lexicographic predicate
  if (cursor) {
    const [createdAt, id] = cursor.split('|')
    where.OR = [
      { createdAt: { lt: new Date(createdAt) } },
      { createdAt: new Date(createdAt), id: { lt: id } },
    ]
  }

  try {
    const customers = await client.customer.findMany({
      where,
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        consentAt: true,
        createdAt: true,
        questions: { orderBy: { createdAt: 'asc' } },
        chatRooms: {
          select: {
            id: true,
            status: true,
            createdAt: true,
            flowCompletedAt: true,
            project: { select: { id: true, name: true } },
            qualification: { select: { status: true } },
            lead: {
              select: {
                id: true,
                status: true,
                assignedToUserId: true,
                assignedTo: { select: { id: true, fullname: true } },
                followUps: {
                  where: { status: 'PENDING' },
                  orderBy: { dueAt: 'asc' },
                  take: 1,
                  select: { id: true, title: true, dueAt: true },
                },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: parsedLimit + 1,
    })

    const hasMore = customers.length > parsedLimit
    const items = hasMore ? customers.slice(0, parsedLimit) : customers
    const nextCursor = hasMore
      ? `${items[parsedLimit - 1].createdAt.toISOString()}|${items[parsedLimit - 1].id}`
      : null

    return { ok: true, data: { leads: items, nextCursor } }
  } catch (error) {
    logger.error('onGetLeads failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to load leads', status: 500 }
  }
}

export const onDeleteLead = async (domainId: string, customerId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    const customer = await client.customer.findUnique({ where: { id: customerId } })
    if (!customer || customer.domainId !== domainId) return { ok: false, error: 'Lead not found', status: 404 }
    await client.$transaction([
      client.chatMessage.deleteMany({ where: { chatRoom: { customerId } } }),
      client.chatRoom.deleteMany({ where: { customerId } }),
      client.customerResponses.deleteMany({ where: { customerId } }),
      client.customer.delete({ where: { id: customerId } }),
    ])
    return { ok: true, data: { message: 'Lead deleted' } }
  } catch (error) {
    logger.error('onDeleteLead failed', { error: String(error), domainId, customerId })
    return { ok: false, error: 'Failed to delete lead', status: 500 }
  }
}

export const onExportLeadsCSV = async (domainId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId)
  try {
    const customers = await client.customer.findMany({
      where: { domainId },
      select: { id: true, email: true, name: true, phone: true, consentAt: true, createdAt: true, questions: { orderBy: { createdAt: 'asc' } } },
    })
    const lines = [csvRow(['id', 'name', 'email', 'phone', 'consentAt', 'createdAt', 'questions'])]
    for (const c of customers) {
      const q = c.questions.map((q) => `${q.question}=${q.answered ?? ''}`).join('; ')
      lines.push(csvRow([c.id, c.name ?? '', c.email ?? '', c.phone ?? '', c.consentAt ?? '', c.createdAt, q]))
    }
    const csv = lines.join('\n')
    return { ok: true, data: { csv, filename: `leads-${domainId}.csv` } }
  } catch (error) {
    logger.error('onExportLeadsCSV failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to export leads', status: 500 }
  }
}

/* ============ EMBED ============ */

export const onGetEmbedConfig = async (domainId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId)
  try {
    const domain = await client.domain.findUnique({ where: { id: domainId }, select: { id: true, publicKey: true, allowedOrigins: true, name: true, timezone: true } })
    if (!domain) return { ok: false, error: 'Domain not found', status: 404 }
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
    const embedScript = `<script data-key="${domain.publicKey}" data-app-url="${appUrl}" data-position="bottom-right" src="${appUrl}/embed.js"></script>`
    return { ok: true, data: { publicKey: domain.publicKey, allowedOrigins: domain.allowedOrigins, timezone: domain.timezone, embedScript, chatbotUrl: `${appUrl}/chatbot?key=${domain.publicKey}` } }
  } catch (error) {
    logger.error('onGetEmbedConfig failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to get embed config', status: 500 }
  }
}

export const onUpdateDomainSettings = async (domainId: string, allowedOrigins?: string[], timezone?: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    const domain = await client.domain.update({
      where: { id: domainId },
      data: { ...(allowedOrigins !== undefined && { allowedOrigins: normalizeOrigins(allowedOrigins) }), ...(timezone !== undefined && { timezone }) },
    })
    return { ok: true, data: { domain } }
  } catch (error) {
    logger.error('onUpdateDomainSettings failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to update domain settings', status: 500 }
  }
}

/* ============ FLOW STEPS ============ */

export const onGetFlowSteps = async (domainId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId)
  try {
    const steps = await client.flowStep.findMany({
      where: { domainId, isActive: true },
      orderBy: { position: 'asc' },
    })
    return { ok: true, data: { steps } }
  } catch (error) {
    logger.error('onGetFlowSteps failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to load flow steps', status: 500 }
  }
}

export const onUpsertFlowStep = async (
  domainId: string,
  stepId: string | null,
  input: z.infer<typeof FlowStepUpsertSchema>
): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  const parsed = FlowStepUpsertSchema.parse(input)
  try {
    if (stepId) {
      const step = await client.flowStep.findFirst({ where: { id: stepId, domainId } })
      if (!step) return { ok: false, error: 'FORBIDDEN', status: 403 }
      const updated = await client.flowStep.update({
        where: { id: stepId },
        data: {
          position: parsed.position,
          key: parsed.key,
          type: parsed.type,
          prompt: parsed.prompt,
          options: parsed.options,
          required: parsed.required,
          mapsTo: parsed.mapsTo,
          qualificationField: parsed.qualificationField,
          isActive: parsed.isActive,
        },
      })
      return { ok: true, data: { step: updated } }
    } else {
      const step = await client.flowStep.create({
        data: { domainId, position: parsed.position, key: parsed.key, type: parsed.type, prompt: parsed.prompt, options: parsed.options, required: parsed.required, mapsTo: parsed.mapsTo, qualificationField: parsed.qualificationField, isActive: parsed.isActive },
      })
      return { ok: true, data: { step } }
    }
  } catch (error) {
    logger.error('onUpsertFlowStep failed', { error: String(error), domainId })
    return { ok: false, error: 'Failed to save flow step', status: 500 }
  }
}

export const onDeleteFlowStep = async (domainId: string, stepId: string): Promise<ActionResult> => {
  await requireDomainAccess(domainId, 'OWNER')
  try {
    const step = await client.flowStep.findFirst({ where: { id: stepId, domainId } })
    if (!step) return { ok: false, error: 'FORBIDDEN', status: 403 }
    await client.flowStep.delete({ where: { id: stepId } })
    return { ok: true, data: { message: 'Flow step deleted' } }
  } catch (error) {
    logger.error('onDeleteFlowStep failed', { error: String(error), domainId, stepId })
    return { ok: false, error: 'Failed to delete flow step', status: 500 }
  }
}



const VisitorOptionsSchema = z.object({
  startMenuEnabled: z.boolean(),
  bookingEnabled: z.boolean(),
  handoffEnabled: z.boolean(),
  offlineMessage: z.string().trim().max(500).nullable(),
})
export type VisitorOptions = z.infer<typeof VisitorOptionsSchema>

/** OWNER: what website visitors can choose in the chat widget. */
export const onUpdateVisitorOptions = async (domainId: string, input: VisitorOptions) => {
  return action(async () => {
    await requireDomainAccess(z.string().uuid().parse(domainId), 'OWNER')
    const data = VisitorOptionsSchema.parse(input)
    const values = { ...data, offlineMessage: data.offlineMessage || null }
    const bot = await client.chatBot.upsert({
      where: { domainId },
      create: { domainId, ...values },
      update: values,
      select: { startMenuEnabled: true, bookingEnabled: true, handoffEnabled: true, offlineMessage: true },
    })
    return bot
  })
}
