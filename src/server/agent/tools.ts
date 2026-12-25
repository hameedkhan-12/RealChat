import 'server-only'
import { z } from 'zod'
import { client } from '@/lib/prisma'
import { HttpError } from '@/lib/errors'
import { EmailSchema, NameSchema, PhoneSchema } from '@/lib/validation'
import { generateAvailableSlots } from '@/lib/slots'
import { retrieveKnowledge } from '@/server/knowledge-retrieval'
import { findActiveProjectByAnswer } from '@/server/projects'
import { ensureLeadForRoom } from '@/server/leads'
import { bookVisit } from '@/server/booking'
import { escalateToHuman } from '@/server/handoff'
import { findAvailableUnits, unitSummaryByProject } from '@/server/units'
import { parseAmount } from '@/lib/units'
import { formatMoney, pkrInWords } from '@/lib/payment-plans'
import { approvalsByProject, publicPageUrl } from '@/server/project-approvals'

/**
 * Tools the AI sales agent can call. They are provider-neutral: each carries a
 * JSON schema (what the model sees), a zod parser (what we trust) and a
 * runner that only ever acts inside `ctx.domainId` and `ctx.roomId`. The
 * model never supplies a tenant, room or customer id.
 */

export type AgentChannel = 'WIDGET' | 'WHATSAPP'

export type AgentContext = {
  domainId: string
  roomId: string
  channel: AgentChannel
  now: Date
  /** Test chat in settings: writes are simulated, nothing is saved or sent. */
  dryRun?: boolean
}

/** What happened as a side effect, so the loop can react (stop on handoff). */
export type ToolEffect = 'lead_saved' | 'booked' | 'handoff'

export type ToolOutcome = {
  /** JSON string returned to the model as the tool result. */
  content: string
  isError: boolean
  effect?: ToolEffect
}

export type JsonSchema = {
  type: 'object'
  properties: Record<string, unknown>
  required: string[]
  additionalProperties: false
}

export type AgentTool<I = unknown> = {
  name: string
  description: string
  inputSchema: JsonSchema
  parse: z.ZodType<I, z.ZodTypeDef, unknown>
  /** Writes data: refused once a person has taken the conversation over. */
  mutates: boolean
  /** What a dry run reports, so a test chat shows what would have happened. */
  dryRunEffect?: ToolEffect
  run: (ctx: AgentContext, input: I) => Promise<{ result: unknown; effect?: ToolEffect }>
}

const MAX_SNIPPET_CHARS = 1200
const MAX_KNOWLEDGE_RESULTS = 5
const MAX_SLOTS = 8
const MAX_SLOT_DAYS = 14

const clip = (s: string | null | undefined, max: number) =>
  !s ? null : s.length > max ? `${s.slice(0, max - 1)}…` : s

const str = (max: number) => z.string().trim().min(1).max(max)

function defineTool<I>(tool: AgentTool<I>): AgentTool<unknown> {
  return tool as AgentTool<unknown>
}

// ── search_knowledge ────────────────────────────────────────────────────────

const searchKnowledge = defineTool({
  name: 'search_knowledge',
  description:
    "Search the company's approved knowledge (projects, prices, payment plans, locations, policies). " +
    'Use English keywords even when the visitor writes Urdu or Roman Urdu, e.g. "payment plan installments DHA". ' +
    'Answer only from what this returns; if nothing relevant comes back, say you will confirm with the team.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Keywords to search for.' },
      project: {
        type: 'string',
        description: 'Optional project name or slug to prefer that project\'s knowledge.',
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  parse: z.object({ query: str(300), project: str(120).optional() }).strict(),
  mutates: false,
  async run(ctx, input) {
    const room = await client.chatRoom.findUnique({
      where: { id: ctx.roomId },
      select: { projectId: true },
    })
    const named = input.project ? await findActiveProjectByAnswer(ctx.domainId, input.project) : null
    const { candidates } = await retrieveKnowledge({
      domainId: ctx.domainId,
      question: input.query,
      projectId: named?.id ?? room?.projectId ?? null,
    })
    return {
      result: {
        results: candidates.slice(0, MAX_KNOWLEDGE_RESULTS).map((c) => ({
          title: c.title,
          content: clip(c.content, MAX_SNIPPET_CHARS),
        })),
      },
    }
  },
})

// ── list_projects ───────────────────────────────────────────────────────────

const listProjects = defineTool({
  name: 'list_projects',
  description:
    'List the projects the company is currently selling, with type, city, location and starting price. ' +
    'Use it to match the visitor to a project; never invent projects that are not listed. ' +
    'For questions about approvals, NOCs or legal status, answer only from a project\'s approvals (none listed: say the team will share the documents) ' +
    'and share its projectPage link, where the buyer can check each approval themselves.',
  inputSchema: {
    type: 'object',
    properties: {
      city: { type: 'string', description: 'Optional city to filter by.' },
    },
    required: [],
    additionalProperties: false,
  },
  parse: z.object({ city: str(80).optional() }).strict(),
  mutates: false,
  async run(ctx, input) {
    const projects = await client.realEstateProject.findMany({
      where: {
        domainId: ctx.domainId,
        status: 'ACTIVE',
        isPublic: true,
        ...(input.city ? { city: { equals: input.city, mode: 'insensitive' as const } } : {}),
      },
      select: {
        id: true,
        name: true,
        slug: true,
        type: true,
        city: true,
        location: true,
        priceFrom: true,
        currency: true,
        description: true,
        shareToken: true,
      },
      orderBy: { name: 'asc' },
      take: 30,
    })
    const [units, approvals] = await Promise.all([
      unitSummaryByProject(ctx.domainId, ctx.now),
      approvalsByProject(ctx.domainId, projects.map((p) => p.id)),
    ])
    return {
      result: {
        projects: projects.map(({ id, shareToken, ...p }) => {
          const u = units.get(id)
          const page = publicPageUrl(shareToken)
          return {
            ...p,
            description: clip(p.description, 300),
            // The only source for "is it approved?": never claim an approval that is not listed.
            approvals: approvals.get(id) ?? [],
            ...(page ? { projectPage: page } : {}),
            // Only for projects with a unit list: then find_units is the source of truth.
            ...(u
              ? {
                  unitsAvailable: u.available,
                  availableFrom: u.availableFrom != null ? priceText(u.availableFrom, p.currency) : null,
                }
              : {}),
          }
        }),
      },
    }
  },
})

// ── find_units ──────────────────────────────────────────────────────────────

const priceText = (amount: number, currency: string | null) => {
  const words = pkrInWords(amount, currency || 'PKR')
  return `${formatMoney(amount, currency || 'PKR')}${words ? ` (${words})` : ''}`
}

const findUnits = defineTool({
  name: 'find_units',
  description:
    'Search the units that are available right now (not sold or on hold) in projects that keep a unit list. ' +
    'Use it before saying any unit, floor, size or price is available, and to suggest units that fit the budget. ' +
    'Budgets may be written as "2 crore", "90 lakh" or digits. Offer at most three units at a time.',
  inputSchema: {
    type: 'object',
    properties: {
      project: { type: 'string', description: 'Optional project name or slug.' },
      kind: { type: 'string', description: 'Optional: apartment, house, plot, shop, office, penthouse...' },
      bedrooms: { type: 'integer', description: 'Optional exact number of bedrooms.' },
      budgetMax: { type: 'string', description: 'Optional highest price, e.g. "2.5 crore".' },
      budgetMin: { type: 'string', description: 'Optional lowest price.' },
    },
    required: [],
    additionalProperties: false,
  },
  parse: z
    .object({
      project: str(120).optional(),
      kind: str(40).optional(),
      bedrooms: z.number().int().min(0).max(20).optional(),
      budgetMax: z.union([str(40), z.number()]).optional(),
      budgetMin: z.union([str(40), z.number()]).optional(),
    })
    .strict(),
  mutates: false,
  async run(ctx, input) {
    const room = await client.chatRoom.findUnique({ where: { id: ctx.roomId }, select: { projectId: true } })
    const named = input.project ? await findActiveProjectByAnswer(ctx.domainId, input.project) : null
    if (input.project && !named) return { result: { error: 'PROJECT_NOT_FOUND', hint: 'Use list_projects for the exact names.' } }
    const projectId = named?.id ?? (input.project ? null : room?.projectId ?? null)
    const maxPrice = input.budgetMax != null ? parseAmount(input.budgetMax) : null
    const minPrice = input.budgetMin != null ? parseAmount(input.budgetMin) : null
    // Searching "apartment" also finds "2-bed apartment"; a plain "flat" means an apartment.
    const kind = input.kind && /^flats?$/i.test(input.kind) ? 'apartment' : input.kind?.replace(/s$/i, '')
    const { units, total } = await findAvailableUnits(
      ctx.domainId,
      { projectId, kind, bedrooms: input.bedrooms ?? null, maxPrice, minPrice, limit: 8 },
      ctx.now
    )
    const listed = projectId
      ? await client.propertyUnit.count({ where: { domainId: ctx.domainId, projectId } })
      : await client.propertyUnit.count({ where: { domainId: ctx.domainId } })
    return {
      result: {
        ...(listed === 0
          ? { note: 'This company keeps no unit list here. Do not claim specific units are available; use search_knowledge and offer the team.' }
          : {}),
        totalMatching: total,
        units: units.map((u) => ({
          project: u.project.name,
          unit: u.code,
          kind: u.kind,
          bedrooms: u.bedrooms,
          size: u.size,
          floor: u.floor,
          block: u.block,
          price: priceText(Number(u.price), u.project.currency),
          features: clip(u.features, 200),
          floorPlan: u.floorPlanUrl,
        })),
      },
    }
  },
})

// ── save_lead_details ───────────────────────────────────────────────────────

const SaveLeadInput = z
  .object({
    name: NameSchema.optional(),
    phone: PhoneSchema.optional(),
    email: EmailSchema.optional(),
    project: str(120).optional(),
    propertyType: str(120).optional(),
    budget: str(120).optional(),
    purpose: str(120).optional(),
    timeline: str(120).optional(),
    contactPreference: str(60).optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'EMPTY')

const saveLeadDetails = defineTool({
  name: 'save_lead_details',
  description:
    'Save what the visitor has told you about themselves and what they want. Call it as soon as you learn ' +
    'any of these, and again when you learn more; only send fields the visitor actually gave. ' +
    'Write values in English (translate Urdu or Roman Urdu), e.g. budget "PKR 2-3 crore", purpose "investment".',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      phone: { type: 'string', description: 'With country code when known, e.g. +923001234567.' },
      email: { type: 'string' },
      project: { type: 'string', description: 'Project name exactly as list_projects shows it.' },
      propertyType: { type: 'string', description: 'e.g. apartment, house, plot, shop, office.' },
      budget: { type: 'string' },
      purpose: { type: 'string', description: 'e.g. living, investment, rental income.' },
      timeline: { type: 'string', description: 'When they want to buy, e.g. within 3 months.' },
      contactPreference: { type: 'string', description: 'e.g. WhatsApp, call, email.' },
    },
    required: [],
    additionalProperties: false,
  },
  parse: SaveLeadInput,
  mutates: true,
  dryRunEffect: 'lead_saved',
  async run(ctx, input) {
    const { name, phone, email, project, ...qualification } = input
    const outcome = await client.$transaction(async (tx) => {
      const room = await tx.chatRoom.findUniqueOrThrow({
        where: { id: ctx.roomId },
        select: { customerId: true, projectId: true, customer: { select: { name: true } } },
      })

      // A visitor may correct their phone or email; a name already given is
      // kept (the model may only have guessed one from a greeting).
      const customerData = {
        ...(phone ? { phone } : {}),
        ...(email ? { email } : {}),
        ...(name && !room.customer.name?.trim() ? { name } : {}),
      }
      if (Object.keys(customerData).length) {
        await tx.customer.update({ where: { id: room.customerId }, data: customerData })
      }

      const matched = project ? await findActiveProjectByAnswer(ctx.domainId, project, tx) : null
      if (matched && matched.id !== room.projectId) {
        await tx.chatRoom.update({ where: { id: ctx.roomId }, data: { projectId: matched.id } })
      }

      const fields = Object.fromEntries(
        Object.entries(qualification).filter(([, v]) => v !== undefined)
      ) as Partial<Record<keyof typeof qualification, string>>
      if (Object.keys(fields).length) {
        await tx.leadQualification.upsert({
          where: { roomId: ctx.roomId },
          create: { roomId: ctx.roomId, domainId: ctx.domainId, ...fields },
          update: fields,
        })
      }

      const lead = await ensureLeadForRoom(tx, ctx.roomId)
      return { leadCaptured: Boolean(lead), project: matched?.name ?? null, projectUnknown: Boolean(project && !matched) }
    })
    return { result: { saved: true, ...outcome }, effect: 'lead_saved' }
  },
})

// ── find_visit_slots ────────────────────────────────────────────────────────

const findVisitSlots = defineTool({
  name: 'find_visit_slots',
  description:
    'Find open times for an office or site visit, or a video call. Times are in the office timezone: for a buyer abroad, say the office time and offer a video call when videoCallsOffered. Offer the visitor two or three of the returned times; ' +
    'never offer a time that this tool did not return.',
  inputSchema: {
    type: 'object',
    properties: {
      fromDate: { type: 'string', description: 'First day to search, YYYY-MM-DD in the office timezone. Defaults to today.' },
      days: { type: 'integer', description: 'How many days to search, 1-14. Defaults to 7.' },
    },
    required: [],
    additionalProperties: false,
  },
  parse: z
    .object({
      fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      days: z.number().int().min(1).max(MAX_SLOT_DAYS).optional(),
    })
    .strict(),
  mutates: false,
  async run(ctx, input) {
    const domain = await client.domain.findUniqueOrThrow({
      where: { id: ctx.domainId },
      select: { slotMinutes: true, bufferMinutes: true, minNoticeHours: true, maxDaysAhead: true, timezone: true, videoVisitsEnabled: true },
    })
    // A day boundary a little before the requested date in UTC: slot
    // generation already drops past times and those under minimum notice.
    const requested = input.fromDate ? new Date(`${input.fromDate}T00:00:00Z`) : ctx.now
    const from = new Date(Math.max(requested.getTime() - 14 * 3600_000, ctx.now.getTime()))
    const to = new Date(from.getTime() + (input.days ?? 7) * 86_400_000)
    const slots = await generateAvailableSlots(ctx.domainId, domain, from, to)
    const open = slots.filter((s) => s.available).slice(0, MAX_SLOTS)
    return {
      result: {
        timezone: domain.timezone,
        // The same times work for a video call; offer it to buyers who live abroad.
        videoCallsOffered: domain.videoVisitsEnabled,
        slots: open.map((s) => ({
          startsAt: s.start.toISOString(),
          date: s.dateLocal,
          time: s.startLocal,
        })),
      },
    }
  },
})

// ── book_visit ──────────────────────────────────────────────────────────────

const bookVisitTool = defineTool({
  name: 'book_visit',
  description:
    'Book a visit at a time find_visit_slots returned, after the visitor has chosen it and given their name ' +
    'and email. A confirmation email with a link to reschedule or cancel is sent to them.',
  inputSchema: {
    type: 'object',
    properties: {
      startsAt: { type: 'string', description: 'The slot startsAt value, exactly as find_visit_slots returned it.' },
      name: { type: 'string' },
      email: { type: 'string' },
      phone: { type: 'string' },
      mode: {
        type: 'string',
        enum: ['site', 'video'],
        description: 'video for a live video walkthrough (only when find_visit_slots says videoCallsOffered); site otherwise.',
      },
    },
    required: ['startsAt', 'name', 'email'],
    additionalProperties: false,
  },
  parse: z
    .object({
      startsAt: z.string().datetime(),
      name: NameSchema,
      email: EmailSchema,
      phone: PhoneSchema.optional(),
      mode: z.enum(['site', 'video']).optional(),
    })
    .strict(),
  mutates: true,
  dryRunEffect: 'booked',
  async run(ctx, input) {
    try {
      const { booking, timezone } = await bookVisit({
        domainId: ctx.domainId,
        roomId: ctx.roomId,
        startsAt: new Date(input.startsAt),
        name: input.name,
        email: input.email,
        phone: input.phone ?? null,
        mode: input.mode === 'video' ? 'VIDEO' : 'SITE',
      })
      return {
        result: {
          booked: true,
          startsAt: booking.startsAt.toISOString(),
          timezone,
          confirmationEmailTo: input.email,
          ...(booking.mode === 'VIDEO' ? { videoCall: booking.meetingUrl ?? 'The team will call on WhatsApp video.' } : {}),
        },
        effect: 'booked',
      }
    } catch (error) {
      if (error instanceof HttpError && error.code === 'VIDEO_VISITS_OFF') {
        return { result: { booked: false, reason: 'Video calls are not offered. Book a site visit instead.' } }
      }
      if (error instanceof HttpError && error.code === 'SLOT_UNAVAILABLE') {
        return { result: { booked: false, reason: 'That time was just taken or is not open. Call find_visit_slots again.' } }
      }
      throw error
    }
  },
})

// ── handoff_to_human ────────────────────────────────────────────────────────

const handoffToHuman = defineTool({
  name: 'handoff_to_human',
  description:
    'Pass the conversation to a person on the sales team. Use it when the visitor asks for a person, wants to ' +
    'negotiate price, has a complaint, or asks something the knowledge cannot answer after one search. ' +
    'After this, write one short message telling the visitor a team member will reply.',
  inputSchema: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: 'One line for the team, in English.' },
    },
    required: ['reason'],
    additionalProperties: false,
  },
  parse: z.object({ reason: str(300) }).strict(),
  mutates: true,
  dryRunEffect: 'handoff',
  async run(ctx, input) {
    const room = await client.chatRoom.findUniqueOrThrow({
      where: { id: ctx.roomId },
      select: { customer: { select: { email: true, phone: true } } },
    })
    const hasCustomer = Boolean(room.customer.email || room.customer.phone)
    const result = await escalateToHuman({ id: ctx.roomId, domainId: ctx.domainId, hasCustomer })
    // The reason goes on the lead's timeline when there is a lead to note it on.
    const lead = await client.lead.findUnique({ where: { roomId: ctx.roomId }, select: { id: true } })
    if (lead) {
      await client.leadActivity.create({
        data: {
          leadId: lead.id,
          domainId: ctx.domainId,
          type: 'NOTE_ADDED',
          metadata: { handoffRequestedBy: 'ai_agent', reason: input.reason },
        },
      })
    }
    return {
      result: { handedOff: true, officeOpen: !result.offline, contactKnown: hasCustomer },
      effect: 'handoff',
    }
  },
})

export const AGENT_TOOLS: readonly AgentTool[] = [
  searchKnowledge,
  listProjects,
  findUnits,
  saveLeadDetails,
  findVisitSlots,
  bookVisitTool,
  handoffToHuman,
]

const TOOLS_BY_NAME = new Map(AGENT_TOOLS.map((t) => [t.name, t]))

const fail = (error: string, detail?: unknown): ToolOutcome => ({
  content: JSON.stringify({ error, ...(detail ? { detail } : {}) }),
  isError: true,
})

/**
 * Runs one tool call from the model. Never throws: bad input, a takeover or a
 * failing tool all become an error result the model can recover from.
 */
export async function runAgentTool(ctx: AgentContext, name: string, rawInput: unknown): Promise<ToolOutcome> {
  const tool = TOOLS_BY_NAME.get(name)
  if (!tool) return fail('UNKNOWN_TOOL')

  const parsed = tool.parse.safeParse(rawInput)
  if (!parsed.success) {
    return fail(
      'INVALID_INPUT',
      parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
    )
  }

  if (tool.mutates && ctx.dryRun) {
    return {
      content: JSON.stringify({ ok: true, testChat: 'Simulated: nothing was saved, booked or handed off.' }),
      isError: false,
      effect: tool.dryRunEffect,
    }
  }

  if (tool.mutates) {
    const room = await client.chatRoom.findFirst({
      where: { id: ctx.roomId, domainId: ctx.domainId },
      select: { status: true },
    })
    if (!room) return fail('ROOM_NOT_FOUND')
    if (room.status !== 'BOT') return fail('A_PERSON_HAS_TAKEN_OVER')
  }

  try {
    const { result, effect } = await tool.run(ctx, parsed.data)
    return { content: JSON.stringify(result), isError: false, effect }
  } catch (error) {
    return fail(error instanceof HttpError ? error.code : 'TOOL_FAILED')
  }
}
