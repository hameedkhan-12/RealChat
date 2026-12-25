import { z } from 'zod'
import { PUBLIC_KEY_RE } from '@/lib/public-key'

export const EmailSchema = z.string().trim().toLowerCase().email().max(254)
export const NameSchema = z.string().trim().min(1).max(120)
export const PhoneSchema = z
  .string()
  .trim()
  .transform((s) => s.replace(/[\s().-]/g, ''))
  .refine((s) => /^\+?[0-9]{7,15}$/.test(s), 'INVALID_PHONE')

export const PublicKeySchema = z.string().regex(PUBLIC_KEY_RE)
export const LocaleSchema = z.enum(['en', 'ar'])
export const IanaTimezoneSchema = z.string().max(64).refine((tz) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true } catch { return false }
}, 'INVALID_TIMEZONE')

const PageUrlSchema = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((v) => /^https?:\/\//i.test(v), 'INVALID_PAGE_URL')

/** Referrer is accepted as a full http(s) URL; only its host is persisted. */
const ReferrerUrlSchema = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((v) => /^https?:\/\//i.test(v), 'INVALID_REFERRER')

/** Advertising click IDs are opaque tokens; never treat them as identity. */
const ClickIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_.~-]+$/, 'INVALID_CLICK_ID')

const UTM_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'utm_id',
] as const
const UtmKeySchema = z.enum(UTM_KEYS)
const UtmSchema = z
  .record(UtmKeySchema, z.string().trim().max(150))
  .refine((o) => Object.keys(o).length <= UTM_KEYS.length, 'TOO_MANY_KEYS')

export const AttributionTouchSchema = z.object({
  pageUrl: PageUrlSchema.optional(),
  utm: UtmSchema.optional(),
  referrer: ReferrerUrlSchema.optional(),
  gclid: ClickIdSchema.optional(),
  fbclid: ClickIdSchema.optional(),
})
export type AttributionTouchInput = z.infer<typeof AttributionTouchSchema>

export const SessionBody = z.object({
  key: PublicKeySchema,
  turnstileToken: z.string().trim().max(2048).optional(),
  pageUrl: PageUrlSchema.optional(),
  utm: UtmSchema.optional(),
  referrer: ReferrerUrlSchema.optional(),
  gclid: ClickIdSchema.optional(),
  fbclid: ClickIdSchema.optional(),
  locale: LocaleSchema.optional(),
  idempotencyKey: z.string().uuid().optional(),
})

/** Attribution updates from an already-authenticated widget session. */
export const WidgetTouchBody = AttributionTouchSchema

export const AnalyticsPresetSchema = z.enum([
  'today',
  'last7',
  'last30',
  'month',
  'custom',
])
export const AttributionTouchKindSchema = z.enum(['first', 'last'])
export const AnalyticsFilterSchema = z.object({
  preset: AnalyticsPresetSchema.default('last30'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  touch: AttributionTouchKindSchema.default('last'),
  campaign: z.string().trim().max(150).optional(),
})
export type AnalyticsFilter = z.infer<typeof AnalyticsFilterSchema>

export const MessageBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('CONSENT'), accepted: z.boolean() }),
  z.object({
    kind: z.literal('FLOW_ANSWER'),
    stepKey: z.string().trim().min(1).max(60),
    answer: z.union([
      z.string().max(2000),
      z.array(z.string().max(200)).max(20),
      z.number(),
      z.boolean(),
      z.null(),
    ]),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
  z.object({ kind: z.literal('QUESTION'), content: z.string().trim().min(1).max(2000), locale: z.string().min(2).max(10).optional() }),
  // Start the guided questions from the start menu.
  z.object({ kind: z.literal('START_FLOW') }),
])

/** A visitor who reached the team out of hours asks to be called back. */
export const CallbackBody = z.object({
  name: NameSchema.optional(),
  phone: PhoneSchema,
})

export const HandoffBody = z.object({ reason: z.string().trim().max(300).optional() })

export const AvailabilityQuery = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
})

/** Name and contact may be left out when the chat already collected them. */
export const BookingBody = z.object({
  startsAt: z.string().datetime(),
  name: NameSchema.optional(),
  email: EmailSchema.optional(),
  phone: PhoneSchema.optional(),
  visitorTimezone: IanaTimezoneSchema.optional(),
  mode: z.enum(['SITE', 'VIDEO']).optional(),
})

export const ManageCancelBody = z.object({
  bookingId: z.string().uuid(),
  token: z.string().min(32).max(128),
})

export const FlowStepTypeSchema = z.enum(['CHOICE', 'MULTI_CHOICE', 'TEXT', 'NUMBER', 'EMAIL', 'PHONE'])
export const FlowStepMapsToSchema = z.enum(['NONE', 'NAME', 'EMAIL', 'PHONE'])
export const FlowStepQualificationFieldSchema = z.enum([
  'NONE',
  'PROJECT',
  'PROPERTY_TYPE',
  'BUDGET',
  'PURPOSE',
  'TIMELINE',
  'CONTACT_PREFERENCE',
])

export const RealEstateProjectTypeSchema = z.enum([
  'RESIDENTIAL',
  'COMMERCIAL',
  'MIXED_USE',
  'LAND',
])
export const RealEstateProjectStatusSchema = z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED'])

export const RealEstateProjectSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'INVALID_SLUG')

export const RealEstateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(120).optional().nullable(),
  type: RealEstateProjectTypeSchema,
  status: RealEstateProjectStatusSchema,
  isPublic: z.boolean().default(true),
  city: z.string().trim().max(120).optional().nullable(),
  location: z.string().trim().max(200).optional().nullable(),
  description: z.string().trim().max(4000).optional().nullable(),
  // Kept as strings: project pricing is marketing copy, not accounting data.
  priceFrom: z.string().trim().max(80).optional().nullable(),
  currency: z.string().trim().max(8).optional().nullable(),
  aliases: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
})
export type RealEstateProjectInput = z.infer<typeof RealEstateProjectInputSchema>

export const LeadQualificationStatusSchema = z.enum([
  'NEW',
  'IN_PROGRESS',
  'QUALIFIED',
  'CONTACTED',
  'CLOSED',
])

export const LeadQualificationInputSchema = z.object({
  propertyType: z.string().trim().max(120).nullable().optional(),
  budget: z.string().trim().max(120).nullable().optional(),
  purpose: z.string().trim().max(120).nullable().optional(),
  timeline: z.string().trim().max(120).nullable().optional(),
  contactPreference: z.string().trim().max(120).nullable().optional(),
  status: LeadQualificationStatusSchema.optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
})
export type LeadQualificationInput = z.infer<typeof LeadQualificationInputSchema>

export const LeadStatusSchema = z.enum([
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'SITE_VISIT_SCHEDULED',
  'SITE_VISIT_COMPLETED',
  'NEGOTIATION',
  'CONVERTED',
  'LOST',
])
export type LeadStatus = z.infer<typeof LeadStatusSchema>

export const FollowUpStatusSchema = z.enum(['PENDING', 'COMPLETED', 'CANCELLED'])

export const LeadTransitionInputSchema = z.object({
  status: LeadStatusSchema,
  note: z.string().trim().max(2000).optional().nullable(),
  lostReason: z.string().trim().max(1000).optional().nullable(),
})
export type LeadTransitionInput = z.infer<typeof LeadTransitionInputSchema>

export const LeadAssignInputSchema = z.object({
  // null explicitly unassigns the sales owner.
  assignedToUserId: z.string().uuid().nullable(),
})
export type LeadAssignInput = z.infer<typeof LeadAssignInputSchema>

export const LeadNoteInputSchema = z.object({
  note: z.string().trim().min(1).max(2000),
})
export type LeadNoteInput = z.infer<typeof LeadNoteInputSchema>

export const LeadFollowUpInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  dueAt: z.coerce.date(),
  // Optional for OWNER reassignment; defaults to the caller.
  assignedToUserId: z.string().uuid().optional().nullable(),
})
export type LeadFollowUpInput = z.infer<typeof LeadFollowUpInputSchema>

export const WidgetPositionSchema = z.enum(['BOTTOM_RIGHT', 'BOTTOM_LEFT'])

/** Shared widget config contract used by both API and client. */
export const WidgetConfigSchema = z.object({
  ok: z.literal(true),
  domain: z.object({
    publicKey: PublicKeySchema,
    name: z.string().min(1).max(200),
    timezone: IanaTimezoneSchema,
    defaultLocale: LocaleSchema,
  }),
  brand: z.object({
    name: z.string().min(1).max(200),
    logoUrl: z.string().nullable(),
    primaryColor: z.string().nullable(),
    textColor: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    position: WidgetPositionSchema,
    welcomeMessage: z.string().nullable(),
    consentText: z.string().nullable(),
    privacyPolicyUrl: z.string().nullable(),
    offlineMessage: z.string().nullable(),
    showPoweredBy: z.boolean(),
    launcherLabel: z.string().nullable(),
  }),
  features: z.object({
    questionnaire: z.boolean(),
    handoff: z.boolean(),
    booking: z.boolean(),
    startMenu: z.boolean().default(false),
  }),
  turnstile: z.object({
    enabled: z.boolean(),
    siteKey: z.string().nullable(),
  }),
  flow: z.object({
    version: z.number().int().nonnegative(),
    steps: z.array(
      z.object({
        key: z.string().min(1).max(60),
        question: z.string(),
        type: FlowStepTypeSchema,
        required: z.boolean(),
        // Always an array: the API must never emit null for list fields.
        options: z.array(z.string()).default([]),
      }),
    ),
  }),
})
export type WidgetConfigResponse = z.infer<typeof WidgetConfigSchema>

export const FlowStepOptionSchema = z.object({
  label: z.string().trim().min(1).max(200),
  value: z.string().trim().min(1).max(200),
  nextStepKey: z.string().trim().min(1).max(60).optional(),
})

/** What the chat-flow builder sends. Keys, positions and option values are decided on the server. */
export const FlowStepSaveSchema = z.object({
  prompt: z.string().trim().min(1, 'Write the question.').max(2000),
  type: FlowStepTypeSchema,
  options: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(200),
        nextStepKey: z.string().trim().min(1).max(60).optional(),
      }),
    )
    .max(50),
  required: z.boolean(),
  saveAs: z.enum(['NONE', 'NAME', 'EMAIL', 'PHONE', 'PROJECT', 'PROPERTY_TYPE', 'BUDGET', 'PURPOSE', 'TIMELINE', 'CONTACT_PREFERENCE']),
  isActive: z.boolean(),
})

/** Shared widget questionnaire answer contract (used by API and client). */
export const FlowAnswerRequestSchema = z.object({
  type: z.literal('FLOW_ANSWER'),
  stepKey: z.string().trim().min(1).max(60),
  answer: z.union([
    z.string().max(2000),
    z.array(z.string().max(200)).max(20),
    z.number(),
    z.boolean(),
    z.null(),
  ]),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
})

export type FlowAnswerRequest = z.infer<typeof FlowAnswerRequestSchema>

export const FlowAnswerStepSchema = z.object({
  key: z.string(),
  question: z.string(),
  type: z.string(),
  required: z.boolean(),
  options: z.array(z.string()).optional(),
})

export const FlowAnswerResponseSchema = z.object({
  ok: z.literal(true),
  flowCompleted: z.boolean(),
  currentStep: FlowAnswerStepSchema.nullable(),
  savedAnswer: z.object({
    stepKey: z.string(),
    answer: z.unknown(),
  }),
})

export type FlowAnswerResponse = z.infer<typeof FlowAnswerResponseSchema>

export const isHexColor = (v?: string | null) => !v || /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v)
export const isHttpsUrl = (v?: string | null) => {
  if (!v) return true
  try { return new URL(v).protocol === 'https:' } catch { return false }
}
