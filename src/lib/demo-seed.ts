/**
 * Sample data for `npm run demo`: a realistic Pakistani real-estate website
 * with projects, units, answers, a chat flow, conversations, leads in every
 * stage, follow-ups, site visits and a payment plan. Pure and deterministic
 * (same `now`, same plan), so the writer in src/server/demo-seed.ts stays thin
 * and the shape can be tested without a database.
 */
import type { LeadStatus } from '@prisma/client'
import { FLOW_END } from '@/lib/flow-builder'
import { buildSchedule, type InstallmentRow } from '@/lib/payment-plans'

export const DEMO_DOMAIN_NAME = 'demo-realty.test'
export const DEMO_TIMEZONE = 'Asia/Karachi'
/** Pakistan has no daylight saving, so a fixed offset is exact. */
const PKT_OFFSET_HOURS = 5
const HOUR = 3_600_000
const DAY = 24 * HOUR

// ── Safety ──────────────────────────────────────────────────────────────────

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'postgres', 'db', 'host.docker.internal'])

/**
 * Why the demo must not run against this database, or null when it may.
 * Only local databases pass unless `force` is set; production never does.
 */
export function demoRefusal(input: { databaseUrl: string | undefined; nodeEnv: string | undefined; force: boolean }): string | null {
  if (input.nodeEnv === 'production') return 'NODE_ENV is production. The demo only runs on a development database.'
  if (!input.databaseUrl) return 'DATABASE_URL is not set.'
  let host: string
  try {
    host = new URL(input.databaseUrl).hostname.toLowerCase()
  } catch {
    return 'DATABASE_URL is not a valid URL.'
  }
  if (LOCAL_HOSTS.has(host) || input.force) return null
  return `DATABASE_URL points at ${host}, which is not a local database. If it is a throwaway test database, run again with --force.`
}

// ── Time ────────────────────────────────────────────────────────────────────

/** `hour`:`minute` Pakistan time, `days` days from today in Pakistan. */
export function pktAt(now: Date, days: number, hour: number, minute = 0): Date {
  const local = new Date(now.getTime() + PKT_OFFSET_HOURS * HOUR)
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + days, hour - PKT_OFFSET_HOURS, minute))
}

/** Small seeded generator (mulberry32) so every run makes the same sample. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ── Plan types ──────────────────────────────────────────────────────────────

export type DemoUnit = {
  code: string
  kind: string
  bedrooms: number | null
  size: string
  floor: string | null
  block: string | null
  price: number
  /** Held or sold to the person with this key. */
  heldFor?: string
  heldHours?: number
  soldTo?: string
}

export type DemoProject = {
  key: string
  name: string
  slug: string
  type: 'RESIDENTIAL' | 'COMMERCIAL' | 'MIXED_USE' | 'LAND'
  status: 'ACTIVE' | 'DRAFT'
  city: string
  location: string
  priceFrom: string
  description: string
  aliases: string[]
  units: DemoUnit[]
}

export type DemoKnowledge = { project: string | null; category: string; title: string; content: string }

export type DemoFlowOption = { label: string; value: string; nextStepKey?: string }
export type DemoFlowStep = {
  key: string
  type: 'CHOICE' | 'TEXT' | 'PHONE' | 'EMAIL'
  prompt: string
  options: DemoFlowOption[]
  mapsTo: 'NONE' | 'NAME' | 'EMAIL' | 'PHONE'
  qualificationField: 'NONE' | 'PROJECT' | 'PROPERTY_TYPE' | 'BUDGET' | 'PURPOSE' | 'TIMELINE'
  required: boolean
}

export type DemoMessage = { from: 'VISITOR' | 'BOT' | 'AGENT'; text: string; at: Date }

export type DemoPerson = {
  key: string
  name: string | null
  phone: string | null
  email: string | null
  channel: 'WIDGET' | 'WHATSAPP'
  project: string | null
  roomStatus: 'BOT' | 'WAITING_AGENT' | 'LIVE' | 'CLOSED'
  startedAt: Date
  lastActivityAt: Date
  messages: DemoMessage[]
  /** Unread: the last visitor messages are not marked seen. */
  unread: boolean
  qualification: { propertyType: string; budget: string; purpose: string; timeline: string } | null
  /** Stages the lead went through, oldest first, each with its time. Empty: no lead. */
  stages: Array<{ status: LeadStatus; at: Date }>
  lostReason?: string
  followUps: Array<{ title: string; dueAt: Date; status: 'PENDING' | 'COMPLETED' }>
  bookings: Array<{ startsAt: Date; status: 'CONFIRMED' | 'COMPLETED' | 'NO_SHOW' | 'CANCELLED'; notes?: string }>
  paymentPlan?: { title: string; unitDetails: string; totalPrice: number; installments: InstallmentRow[]; views: number; firstViewedAt: Date; lastViewedAt: Date }
}

export type DemoPlan = {
  domainName: string
  timezone: string
  welcomeMessage: string
  projects: DemoProject[]
  knowledge: DemoKnowledge[]
  flow: DemoFlowStep[]
  people: DemoPerson[]
}

/** The order a lead normally moves through; LOST can follow any open stage. */
export const DEMO_STAGE_PATH: LeadStatus[] = [
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'SITE_VISIT_SCHEDULED',
  'SITE_VISIT_COMPLETED',
  'NEGOTIATION',
  'CONVERTED',
]

/** NEW → … → `target`, one step every `stepHours`, starting at `start`. */
function stagesTo(target: LeadStatus, start: Date, stepHours: number, lostFrom?: LeadStatus): Array<{ status: LeadStatus; at: Date }> {
  const end = target === 'LOST' ? (lostFrom ?? 'CONTACTED') : target
  const path = DEMO_STAGE_PATH.slice(0, DEMO_STAGE_PATH.indexOf(end) + 1)
  if (target === 'LOST') path.push('LOST')
  return path.map((status, i) => ({ status, at: new Date(start.getTime() + i * stepHours * HOUR) }))
}

// ── Catalogue ───────────────────────────────────────────────────────────────

function projects(): DemoProject[] {
  const apt = (code: string, bedrooms: number, floor: string, price: number, extra: Partial<DemoUnit> = {}): DemoUnit => ({
    code,
    kind: 'Apartment',
    bedrooms,
    size: `${bedrooms === 1 ? 650 : bedrooms === 2 ? 1150 : 1650} sq ft`,
    floor,
    block: code.split('-')[0],
    price,
    ...extra,
  })
  const plot = (code: string, marla: number, price: number, extra: Partial<DemoUnit> = {}): DemoUnit => ({
    code,
    kind: 'Plot',
    bedrooms: null,
    size: `${marla} marla`,
    floor: null,
    block: code.split('-')[0],
    price,
    ...extra,
  })
  return [
    {
      key: 'heights',
      name: 'Skyline Heights',
      slug: 'skyline-heights',
      type: 'RESIDENTIAL',
      status: 'ACTIVE',
      city: 'Lahore',
      location: 'Gulberg III, Main Boulevard',
      priceFrom: 'PKR 1.2 crore',
      description: '22-floor apartment tower in Gulberg with 1, 2 and 3 bed units, rooftop pool, gym and 24/7 security. Possession December 2028.',
      aliases: ['skyline', 'heights', 'gulberg tower'],
      units: [
        apt('A-0304', 1, '3', 12_500_000),
        apt('A-0512', 2, '5', 21_000_000, { soldTo: 'omar' }),
        apt('A-0708', 2, '7', 22_500_000, { heldFor: 'ayesha', heldHours: 30 }),
        apt('A-1102', 2, '11', 24_000_000),
        apt('B-0901', 3, '9', 33_000_000),
        apt('B-1204', 3, '12', 35_500_000, { heldFor: 'hira', heldHours: 120 }),
        apt('B-1505', 3, '15', 37_000_000),
        apt('B-1801', 3, '18', 41_000_000, { soldTo: 'farah' }),
      ],
    },
    {
      key: 'gardens',
      name: 'Emerald Gardens',
      slug: 'emerald-gardens',
      type: 'LAND',
      status: 'ACTIVE',
      city: 'Islamabad',
      location: 'Srinagar Highway, near New Airport',
      priceFrom: 'PKR 45 lakh',
      description: 'Gated housing society with 5, 10 and 20 marla plots, NOC approved, on 4-year installments. Development work on site.',
      aliases: ['emerald', 'gardens', 'plots islamabad'],
      units: [
        plot('C-112', 5, 4_500_000),
        plot('C-118', 5, 4_700_000),
        plot('D-031', 10, 9_000_000),
        plot('D-044', 10, 9_500_000, { heldFor: 'usman', heldHours: 40 }),
        plot('E-007', 20, 18_000_000),
        plot('E-019', 20, 19_000_000, { soldTo: 'kamran' }),
      ],
    },
    {
      key: 'mall',
      name: 'Marina Business Centre',
      slug: 'marina-business-centre',
      type: 'COMMERCIAL',
      status: 'ACTIVE',
      city: 'Karachi',
      location: 'DHA Phase 8, Khayaban-e-Ittehad',
      priceFrom: 'PKR 2.8 crore',
      description: 'Shops on the ground and first floor, offices above. Rental guarantee of 8% for the first 2 years.',
      aliases: ['marina', 'business centre', 'shops dha'],
      units: [
        { code: 'G-03', kind: 'Shop', bedrooms: null, size: '320 sq ft', floor: 'Ground', block: 'G', price: 28_000_000 },
        { code: 'G-07', kind: 'Shop', bedrooms: null, size: '410 sq ft', floor: 'Ground', block: 'G', price: 34_000_000 },
        { code: 'O-501', kind: 'Office', bedrooms: null, size: '900 sq ft', floor: '5', block: 'O', price: 42_000_000 },
      ],
    },
    {
      key: 'towers',
      name: 'Bahria Lake Towers',
      slug: 'bahria-lake-towers',
      type: 'RESIDENTIAL',
      status: 'DRAFT',
      city: 'Rawalpindi',
      location: 'Bahria Town Phase 7',
      priceFrom: 'PKR 95 lakh',
      description: 'Launching soon. Draft projects are hidden from visitors and the AI assistant.',
      aliases: [],
      units: [],
    },
  ]
}

function knowledge(): DemoKnowledge[] {
  return [
    { project: null, category: 'Office', title: 'Where is your office?', content: 'Our head office is at 14-B, Main Boulevard, Gulberg III, Lahore. Open Monday to Saturday, 10 am to 7 pm.' },
    { project: null, category: 'Payments', title: 'Which payment methods do you accept?', content: 'Bank transfer, pay order or cheque in the company name. We do not accept cash above PKR 50,000.' },
    { project: null, category: 'Legal', title: 'Are your projects approved?', content: 'Skyline Heights is LDA approved and Emerald Gardens has its RDA NOC. Copies are available at the office.' },
    { project: null, category: 'Overseas', title: 'Can overseas Pakistanis book?', content: 'Yes. Overseas buyers can book online, pay from abroad through Roshan Digital Account and sign documents through a power of attorney.' },
    { project: 'heights', category: 'Payments', title: 'What is the payment plan for Skyline Heights?', content: '20% down payment, 36 monthly installments and 10% on possession. A 5% discount applies on full payment.' },
    { project: 'heights', category: 'Possession', title: 'When is possession of Skyline Heights?', content: 'Structure is complete up to floor 14. Possession is planned for December 2028.' },
    { project: 'heights', category: 'Amenities', title: 'What amenities does Skyline Heights have?', content: 'Rooftop pool, gym, kids play area, 2 basements of parking, backup generators and 24/7 security.' },
    { project: 'gardens', category: 'Payments', title: 'Do you have installments for Emerald Gardens plots?', content: '25% down payment and the rest in 16 quarterly installments over 4 years. No extra charges on installments.' },
    { project: 'gardens', category: 'Development', title: 'What is the development status in Emerald Gardens?', content: 'Roads in blocks C and D are carpeted, electricity poles are installed and the main gate is complete.' },
    { project: 'mall', category: 'Investment', title: 'Is there a rental guarantee at Marina Business Centre?', content: 'Yes, 8% yearly rental return for the first 2 years after possession, paid quarterly.' },
  ]
}

function flow(projectNames: string[]): DemoFlowStep[] {
  const opt = (label: string, nextStepKey?: string): DemoFlowOption => ({ label, value: label, ...(nextStepKey ? { nextStepKey } : {}) })
  return [
    {
      key: 'looking_for',
      type: 'CHOICE',
      prompt: 'Assalam o Alaikum! What are you looking for?',
      options: [opt('Apartment'), opt('Plot'), opt('Shop or office'), opt('Just browsing', FLOW_END)],
      mapsTo: 'NONE',
      qualificationField: 'PROPERTY_TYPE',
      required: true,
    },
    { key: 'project', type: 'CHOICE', prompt: 'Which project interests you?', options: [...projectNames.map((n) => opt(n)), opt('Not sure yet')], mapsTo: 'NONE', qualificationField: 'PROJECT', required: true },
    {
      key: 'budget',
      type: 'CHOICE',
      prompt: 'What is your budget?',
      options: [opt('Under 1 crore'), opt('1 to 3 crore'), opt('Above 3 crore')],
      mapsTo: 'NONE',
      qualificationField: 'BUDGET',
      required: true,
    },
    {
      key: 'timeline',
      type: 'CHOICE',
      prompt: 'When are you planning to buy?',
      options: [opt('This month'), opt('In 3 months'), opt('Later this year')],
      mapsTo: 'NONE',
      qualificationField: 'TIMELINE',
      required: false,
    },
    { key: 'name', type: 'TEXT', prompt: 'May I have your name, please?', options: [], mapsTo: 'NAME', qualificationField: 'NONE', required: true },
    { key: 'phone', type: 'PHONE', prompt: 'Your WhatsApp number, so our advisor can send details?', options: [], mapsTo: 'PHONE', qualificationField: 'NONE', required: true },
  ]
}

// ── People ──────────────────────────────────────────────────────────────────

type Story = {
  key: string
  name: string | null
  phone: string | null
  email: string | null
  channel: 'WIDGET' | 'WHATSAPP'
  project: 'heights' | 'gardens' | 'mall' | null
  /** Days ago the chat started (fractions allowed). */
  ago: number
  target: LeadStatus | null
  lostFrom?: LeadStatus
  lostReason?: string
  roomStatus: DemoPerson['roomStatus']
  unread?: boolean
  lines: Array<[DemoMessage['from'], string]>
  budget?: string
}

const STORIES: Story[] = [
  {
    key: 'ayesha', name: 'Ayesha Malik', phone: '+923001112233', email: 'ayesha.malik@example.com', channel: 'WIDGET', project: 'heights', ago: 2, target: 'QUALIFIED', roomStatus: 'WAITING_AGENT', unread: true, budget: '1 to 3 crore',
    lines: [['VISITOR', 'Assalam o Alaikum, I want a 2 bed apartment in Skyline Heights.'], ['BOT', 'Walaikum Assalam! A-0708 on the 7th floor is available at PKR 2.25 crore. Shall I share the payment plan?'], ['VISITOR', 'Yes please, and can someone call me after 5 pm?']],
  },
  {
    key: 'bilal', name: 'Bilal Ahmed', phone: '+923214445566', email: 'bilal.ahmed@example.com', channel: 'WHATSAPP', project: 'heights', ago: 4, target: 'SITE_VISIT_SCHEDULED', roomStatus: 'LIVE', budget: 'Above 3 crore',
    lines: [['VISITOR', 'Is the 3 bed on a high floor still available?'], ['AGENT', 'Yes, B-1505 on the 15th floor. Would you like to see the show apartment?'], ['VISITOR', 'Sure, today 3 pm works for the site visit.'], ['AGENT', 'Booked. See you at the site office at 3 pm.']],
  },
  {
    key: 'sana', name: 'Sana Tariq', phone: '+923335557788', email: null, channel: 'WIDGET', project: 'gardens', ago: 0.15, target: 'NEW', roomStatus: 'BOT', unread: true, budget: 'Under 1 crore',
    lines: [['VISITOR', 'What is the price of a 10 marla plot in Emerald Gardens?'], ['BOT', '10 marla plots start at PKR 90 lakh with 4-year quarterly installments. May I have your WhatsApp number?'], ['VISITOR', '0333 5557788']],
  },
  {
    key: 'usman', name: 'Usman Riaz', phone: '+923339998877', email: null, channel: 'WHATSAPP', project: 'gardens', ago: 6, target: 'CONTACTED', roomStatus: 'CLOSED', budget: 'Under 1 crore',
    lines: [['VISITOR', 'Kya installments available hain?'], ['BOT', 'Ji haan, 25% down payment aur baqi 16 quarterly installments mein.'], ['AGENT', 'I have put plot D-044 on hold for you until tomorrow evening.']],
  },
  {
    key: 'hira', name: 'Hira Shah', phone: '+923451231231', email: 'hira.shah@example.com', channel: 'WIDGET', project: 'heights', ago: 12, target: 'NEGOTIATION', roomStatus: 'CLOSED', budget: 'Above 3 crore',
    lines: [['VISITOR', 'We visited last week. Can you do anything on the price of B-1204?'], ['AGENT', 'I have sent you a payment plan with a 3% discount on the down payment.'], ['VISITOR', 'Thanks, discussing with my husband tonight.']],
  },
  {
    key: 'omar', name: 'Omar Farooq', phone: '+923007654321', email: 'omar.farooq@example.com', channel: 'WIDGET', project: 'heights', ago: 21, target: 'CONVERTED', roomStatus: 'CLOSED', budget: '1 to 3 crore',
    lines: [['VISITOR', 'I want to book A-0512.'], ['AGENT', 'Congratulations! The booking form and bank details are on your email.'], ['VISITOR', 'Payment done. Thanks!']],
  },
  {
    key: 'farah', name: 'Farah Naz', phone: '+971501234567', email: 'farah.naz@example.com', channel: 'WHATSAPP', project: 'heights', ago: 27, target: 'CONVERTED', roomStatus: 'CLOSED', budget: 'Above 3 crore',
    lines: [['VISITOR', 'I am in Dubai. Can I book B-1801 online?'], ['AGENT', 'Yes, through Roshan Digital Account. I will send you the steps.'], ['VISITOR', 'Transferred the down payment today.']],
  },
  {
    key: 'kamran', name: 'Kamran Akhtar', phone: '+923128889900', email: 'kamran.akhtar@example.com', channel: 'WIDGET', project: 'gardens', ago: 7, target: 'CONVERTED', roomStatus: 'CLOSED', budget: '1 to 3 crore',
    lines: [['VISITOR', 'Corner 20 marla plot chahiye.'], ['AGENT', 'E-019 is a corner plot facing the park.'], ['VISITOR', 'Done, booking it.']],
  },
  {
    key: 'zainab', name: 'Zainab Hussain', phone: '+923211230000', email: 'zainab.h@example.com', channel: 'WIDGET', project: 'mall', ago: 3, target: 'SITE_VISIT_SCHEDULED', roomStatus: 'CLOSED', budget: 'Above 3 crore',
    lines: [['VISITOR', 'Is the 8% rental guarantee in writing?'], ['BOT', 'Yes, it is part of the sale agreement. Would you like to visit the site?'], ['VISITOR', 'Tomorrow at 11 am please.']],
  },
  {
    key: 'hamza', name: 'Hamza Qureshi', phone: '+923004443322', email: null, channel: 'WHATSAPP', project: 'gardens', ago: 9, target: 'SITE_VISIT_COMPLETED', roomStatus: 'CLOSED', budget: 'Under 1 crore',
    lines: [['VISITOR', 'Visited the site today, roads are good.'], ['AGENT', 'Glad you liked it! Shall I hold C-118 for you?'], ['VISITOR', 'Let me confirm by Friday.']],
  },
  {
    key: 'nadia', name: 'Nadia Iqbal', phone: '+923456667788', email: 'nadia.iqbal@example.com', channel: 'WIDGET', project: 'heights', ago: 5, target: 'SITE_VISIT_SCHEDULED', roomStatus: 'CLOSED', budget: '1 to 3 crore',
    lines: [['VISITOR', 'Can I see the show apartment this week?'], ['BOT', 'You are booked for a site visit. You will get a reminder a day before.']],
  },
  {
    key: 'tariq', name: 'Tariq Mehmood', phone: '+923017778899', email: null, channel: 'WIDGET', project: 'gardens', ago: 15, target: 'LOST', lostFrom: 'QUALIFIED', lostReason: 'Budget too low', roomStatus: 'CLOSED', budget: 'Under 1 crore',
    lines: [['VISITOR', 'Anything under 30 lakh?'], ['BOT', 'Our smallest plot is 5 marla at PKR 45 lakh.'], ['VISITOR', 'Too much for me right now.']],
  },
  {
    key: 'imran', name: 'Imran Siddiqui', phone: '+923336665544', email: 'imran.s@example.com', channel: 'WHATSAPP', project: 'mall', ago: 11, target: 'LOST', lostFrom: 'SITE_VISIT_COMPLETED', lostReason: 'Bought elsewhere', roomStatus: 'CLOSED', budget: 'Above 3 crore',
    lines: [['VISITOR', 'Shop G-07 is a bit small for us.'], ['AGENT', 'O-501 has 900 sq ft if an office works.'], ['VISITOR', 'We went with another project, thanks.']],
  },
  {
    key: 'anon', name: null, phone: null, email: null, channel: 'WIDGET', project: null, ago: 0.05, target: null, roomStatus: 'BOT', unread: true,
    lines: [['VISITOR', 'Hi, is this project approved by LDA?'], ['BOT', 'Yes, Skyline Heights is LDA approved. Which project are you asking about?']],
  },
]

const FIRST = ['Ali', 'Fatima', 'Ahmed', 'Maryam', 'Hassan', 'Rabia', 'Saad', 'Mehwish', 'Faisal', 'Amna', 'Waqas', 'Iqra', 'Junaid', 'Sadia', 'Adeel', 'Kiran']
const LAST = ['Khan', 'Butt', 'Chaudhry', 'Raza', 'Javed', 'Aslam', 'Sheikh', 'Mirza', 'Abbasi', 'Rana']
const QUESTIONS = [
  'What is the price of a 2 bed apartment?',
  '5 marla plot ki qeemat kya hai?',
  'Do you have a 3 year installment plan?',
  'Is there parking with the apartment?',
  'When is possession?',
  'Can I get the floor plan on WhatsApp?',
  'Shop ka rent kitna aa jata hai?',
  'Is the society NOC approved?',
]

/** Lighter conversations spread over the last 30 days so the charts have a shape. */
function crowd(): Story[] {
  const r = rng(20261220)
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]
  const out: Story[] = []
  for (let i = 0; i < 30; i++) {
    const ago = 0.3 + (i / 30) * 29 + r() * 0.8
    const name = `${pick(FIRST)} ${pick(LAST)}`
    const roll = r()
    const target: LeadStatus | null = roll < 0.3 ? null : roll < 0.55 ? 'NEW' : roll < 0.75 ? 'CONTACTED' : roll < 0.85 ? 'QUALIFIED' : 'LOST'
    const project = pick(['heights', 'gardens', 'mall', null] as const)
    out.push({
      key: `crowd-${i}`,
      name: target ? name : null,
      phone: target ? `+92300${String(1_000_000 + Math.floor(r() * 8_999_999)).slice(0, 7)}` : null,
      email: null,
      channel: r() < 0.4 ? 'WHATSAPP' : 'WIDGET',
      project,
      ago,
      target,
      lostFrom: 'CONTACTED',
      lostReason: target === 'LOST' ? pick(['Not responding', 'Budget too low', 'Wants ready possession']) : undefined,
      roomStatus: ago < 1 ? 'BOT' : 'CLOSED',
      unread: ago < 1,
      budget: pick(['Under 1 crore', '1 to 3 crore', 'Above 3 crore']),
      lines: [['VISITOR', pick(QUESTIONS)], ['BOT', 'Thanks for asking! Our advisor will share the details. May I have your WhatsApp number?']],
    })
  }
  return out
}

const PROPERTY_TYPE: Record<string, string> = { heights: 'Apartment', gardens: 'Plot', mall: 'Shop or office' }

function person(story: Story, now: Date, plans: DemoProject[]): DemoPerson {
  const startedAt = new Date(now.getTime() - story.ago * DAY)
  // Spread stages across the time the lead has existed, at most a day apart.
  const steps = story.target ? stagesTo(story.target, startedAt, 0, story.lostFrom).length : 0
  const stepHours = steps > 1 ? Math.min(24, (story.ago * 24 * 0.8) / (steps - 1)) : 0
  const stages = story.target ? stagesTo(story.target, startedAt, stepHours, story.lostFrom) : []

  const gap = Math.min(20 * 60_000, (story.ago * DAY * 0.5) / Math.max(1, story.lines.length))
  const messages: DemoMessage[] = story.lines.map(([from, text], i) => ({ from, text, at: new Date(startedAt.getTime() + i * gap) }))
  const lastMessage = messages[messages.length - 1].at
  const lastStage = stages.length ? stages[stages.length - 1].at : startedAt
  const lastActivityAt = new Date(Math.max(lastMessage.getTime(), lastStage.getTime()))

  const p: DemoPerson = {
    key: story.key,
    name: story.name,
    phone: story.phone,
    email: story.email,
    channel: story.channel,
    project: story.project,
    roomStatus: story.roomStatus,
    startedAt,
    lastActivityAt,
    messages,
    unread: story.unread ?? false,
    qualification: story.target && story.project
      ? { propertyType: PROPERTY_TYPE[story.project], budget: story.budget ?? '1 to 3 crore', purpose: story.key === 'zainab' || story.key === 'imran' ? 'Investment' : 'Living', timeline: story.target === 'NEW' ? 'Later this year' : 'In 3 months' }
      : null,
    stages,
    lostReason: story.lostReason,
    followUps: [],
    bookings: [],
  }

  // Follow-ups: one overdue, one due today, one upcoming, one done.
  if (story.key === 'ayesha') p.followUps.push({ title: 'Call after 5 pm with the payment plan', dueAt: pktAt(now, 0, 17, 30), status: 'PENDING' })
  if (story.key === 'usman') p.followUps.push({ title: 'Confirm plot D-044 before the hold ends', dueAt: new Date(now.getTime() - 20 * HOUR), status: 'PENDING' })
  if (story.key === 'hira') {
    p.followUps.push({ title: 'Send revised plan after family discussion', dueAt: pktAt(now, 1, 12), status: 'PENDING' })
    p.followUps.push({ title: 'Share B-1204 floor plan', dueAt: new Date(now.getTime() - 5 * DAY), status: 'COMPLETED' })
  }
  if (story.key === 'hamza') p.followUps.push({ title: 'Ask if he wants C-118 on hold', dueAt: pktAt(now, 2, 11), status: 'PENDING' })

  // Visits: today, tomorrow and later (confirmed), one past without an outcome, and finished ones.
  if (story.key === 'bilal') p.bookings.push({ startsAt: pktAt(now, 0, 15), status: 'CONFIRMED', notes: 'Show apartment, B block' })
  if (story.key === 'zainab') p.bookings.push({ startsAt: pktAt(now, 1, 11), status: 'CONFIRMED' })
  if (story.key === 'nadia') p.bookings.push({ startsAt: pktAt(now, -1, 16), status: 'CONFIRMED', notes: 'Bringing her parents' })
  if (story.key === 'hamza') p.bookings.push({ startsAt: pktAt(now, -3, 12), status: 'COMPLETED' })
  if (story.key === 'hira') p.bookings.push({ startsAt: pktAt(now, -8, 14), status: 'COMPLETED' })
  if (story.key === 'imran') p.bookings.push({ startsAt: pktAt(now, -7, 13), status: 'COMPLETED' })
  if (story.key === 'kamran') p.bookings.push({ startsAt: pktAt(now, -4, 12), status: 'COMPLETED' })
  if (story.key === 'crowd-3') p.bookings.push({ startsAt: pktAt(now, -2, 11), status: 'NO_SHOW' })

  if (story.key === 'hira') {
    const unit = plans.find((x) => x.key === 'heights')!.units.find((u) => u.code === 'B-1204')!
    const price = Math.round(unit.price * 0.97)
    p.paymentPlan = {
      title: 'Skyline Heights B-1204, 3 bed',
      unitDetails: `${unit.code}, ${unit.size}, floor ${unit.floor}`,
      totalPrice: price,
      installments: buildSchedule({ totalPrice: price, downPaymentPct: 20, possessionPct: 10, installments: 36, frequency: 'MONTHLY' }),
      views: 4,
      firstViewedAt: new Date(now.getTime() - 3 * DAY),
      lastViewedAt: new Date(now.getTime() - 2 * HOUR),
    }
  }
  return p
}

export function buildDemoPlan(now: Date): DemoPlan {
  const catalogue = projects()
  const active = catalogue.filter((p) => p.status === 'ACTIVE').map((p) => p.name)
  return {
    domainName: DEMO_DOMAIN_NAME,
    timezone: DEMO_TIMEZONE,
    welcomeMessage: 'Assalam o Alaikum! Looking for an apartment, a plot or a shop? I can help.',
    projects: catalogue,
    knowledge: knowledge(),
    flow: flow(active),
    people: [...STORIES, ...crowd()].map((s) => person(s, now, catalogue)),
  }
}
