/**
 * The plan catalogue: what each tier allows. Safe to import on the client.
 * Prices are what the pricing page shows; change them here. Payments (a
 * gateway later, or a manual transfer recorded by an admin today) only set a
 * workspace's plan and status, never these numbers.
 */
export type PlanTier = 'TRIAL' | 'STARTER' | 'GROWTH' | 'AGENCY'
export type SubscriptionStatus = 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELED'

export type PlanLimits = {
  /** Websites (each with its own widget, leads and settings). */
  websites: number
  /** People in the workspace, owners included, plus pending invites. */
  seats: number
  /** AI agent replies per calendar month (UTC), across all websites. */
  aiReplies: number
  /** Connected WhatsApp Business numbers. */
  whatsappNumbers: number
}

export type PlanFeatures = {
  aiAgent: boolean
  followUps: boolean
  crmWebhooks: boolean
  paymentPlans: boolean
}

export type Plan = {
  tier: PlanTier
  name: string
  /** Monthly price in PKR shown to customers; null = not sold. */
  pricePkr: number | null
  tagline: string
  limits: PlanLimits
  features: PlanFeatures
}

export const TRIAL_DAYS = 14

export const PLANS: Record<PlanTier, Plan> = {
  TRIAL: {
    tier: 'TRIAL',
    name: 'Free trial',
    pricePkr: null,
    tagline: `Everything in Growth for ${TRIAL_DAYS} days.`,
    limits: { websites: 3, seats: 10, aiReplies: 1000, whatsappNumbers: 3 },
    features: { aiAgent: true, followUps: true, crmWebhooks: true, paymentPlans: true },
  },
  STARTER: {
    tier: 'STARTER',
    name: 'Starter',
    pricePkr: 9_999,
    tagline: 'One website and a small sales team.',
    limits: { websites: 1, seats: 3, aiReplies: 500, whatsappNumbers: 1 },
    features: { aiAgent: true, followUps: false, crmWebhooks: false, paymentPlans: false },
  },
  GROWTH: {
    tier: 'GROWTH',
    name: 'Growth',
    pricePkr: 24_999,
    tagline: 'Automatic follow-ups and CRM sync for a busy agency.',
    limits: { websites: 3, seats: 10, aiReplies: 3000, whatsappNumbers: 3 },
    features: { aiAgent: true, followUps: true, crmWebhooks: true, paymentPlans: true },
  },
  AGENCY: {
    tier: 'AGENCY',
    name: 'Agency',
    pricePkr: 59_999,
    tagline: 'Many projects, websites and numbers under one roof.',
    limits: { websites: 10, seats: 30, aiReplies: 10000, whatsappNumbers: 10 },
    features: { aiAgent: true, followUps: true, crmWebhooks: true, paymentPlans: true },
  },
}

/** Plans a customer can move to. */
export const PAID_PLANS: PlanTier[] = ['STARTER', 'GROWTH', 'AGENCY']

/**
 * What a workspace gets once its trial ran out or it was cancelled: existing
 * data and the inbox keep working, human agents keep chatting, nothing new
 * can be added and the paid features pause.
 */
export const LAPSED_PLAN: Plan = {
  tier: 'TRIAL',
  name: 'Paused',
  pricePkr: null,
  tagline: 'Choose a plan to turn the AI agent and follow-ups back on.',
  limits: { websites: 0, seats: 0, aiReplies: 0, whatsappNumbers: 0 },
  features: { aiAgent: false, followUps: false, crmWebhooks: false, paymentPlans: false },
}

export type LimitKey = keyof PlanLimits
export type FeatureKey = keyof PlanFeatures

export const LIMIT_LABELS: Record<LimitKey, string> = {
  websites: 'Websites',
  seats: 'Team members',
  aiReplies: 'AI replies this month',
  whatsappNumbers: 'WhatsApp numbers',
}

export const FEATURE_LABELS: Record<FeatureKey, string> = {
  aiAgent: 'AI sales agent',
  followUps: 'Automatic follow-ups and visit reminders',
  crmWebhooks: 'CRM integration (webhooks)',
  paymentPlans: 'Payment-plan links with open tracking',
}

export type PlanState = {
  plan: Plan
  /** The tier the workspace is on, even when lapsed. */
  tier: PlanTier
  status: SubscriptionStatus
  /** Trial over or cancelled: paid features are paused. */
  lapsed: boolean
  trialEndsAt: Date | null
  currentPeriodEnd: Date | null
  /** Whole days left in the trial, when trialling. */
  trialDaysLeft: number | null
}

const DAY = 86_400_000

/** Pure: the effective plan for a workspace row at `now`. */
export function resolvePlan(
  workspace: { plan: PlanTier; subscriptionStatus: SubscriptionStatus; trialEndsAt: Date | null; currentPeriodEnd: Date | null },
  now: Date = new Date()
): PlanState {
  const { plan: tier, subscriptionStatus: status, trialEndsAt, currentPeriodEnd } = workspace
  // A trial with no end date (set by an admin, or a workspace made outside
  // sign-up) does not run out.
  const trialOver = status === 'TRIALING' && trialEndsAt !== null && trialEndsAt.getTime() <= now.getTime()
  const lapsed = trialOver || status === 'CANCELED'
  const trialDaysLeft =
    status === 'TRIALING' && trialEndsAt && !trialOver ? Math.max(1, Math.ceil((trialEndsAt.getTime() - now.getTime()) / DAY)) : null
  return { plan: lapsed ? LAPSED_PLAN : PLANS[tier], tier, status, lapsed, trialEndsAt, currentPeriodEnd, trialDaysLeft }
}

/** The shell's plan banner: trial ending soon, ended or cancelled, or payment late. */
export type PlanNotice = { kind: 'trial'; daysLeft: number } | { kind: 'lapsed'; cancelled: boolean } | { kind: 'past_due' }

/** Friendly text for the 402 codes plan checks return, for toasts and forms. */
export const PLAN_ERROR_MESSAGES: Record<string, string> = {
  PLAN_LIMIT: 'You have reached your plan limit. Upgrade under Billing to add more.',
  PLAN_FEATURE: 'Your plan does not include this. Upgrade under Billing to turn it on.',
}

export function planErrorText(error: string | undefined | null): string | null {
  return (error && PLAN_ERROR_MESSAGES[error]) || null
}

export function formatPkr(amount: number): string {
  return `Rs ${amount.toLocaleString('en-PK')}`
}
