import { renderEmailLayout, type EmailRow } from './email-layout'

/**
 * Customer-facing follow-up and visit messages. Like the visitor
 * confirmation, they carry no internal notes, budgets or dashboard links.
 */

type Base = { companyName: string; customerName: string | null }

const hi = (name: string | null) => (name ? `Hi ${name.split(' ')[0]},` : 'Hi,')

const NURTURE_STEPS: Array<(project: string) => { subject: string; heading: string; intro: string }> = [
  (project) => ({
    subject: `Still looking at ${project}?`,
    heading: 'Can we help you take the next step?',
    intro: `Thanks for getting in touch about ${project}. Would you like the latest prices and payment plan, or a site visit at a time that suits you? Just reply to this email and our team will get back to you.`,
  }),
  (project) => ({
    subject: `Site visits for ${project}`,
    heading: 'See it in person',
    intro: `Many of our buyers decide after seeing ${project} on site. We can arrange a visit on a weekday or at the weekend. Reply with a day and time that works for you.`,
  }),
  (project) => ({
    subject: 'Should we keep you posted?',
    heading: 'One last check-in',
    intro: `We don't want to fill your inbox. If you are still interested in ${project}, reply and we'll share new availability and offers. If not, no reply is needed and we won't follow up again.`,
  }),
]

export function buildLeadNurtureEmail(ctx: Base & { projectName: string | null; step: number }) {
  const project = ctx.projectName ?? 'our projects'
  const copy = NURTURE_STEPS[Math.min(Math.max(ctx.step, 1), NURTURE_STEPS.length) - 1](project)
  return {
    subject: `${copy.subject} · ${ctx.companyName}`,
    ...renderEmailLayout({
      companyName: ctx.companyName,
      heading: copy.heading,
      intro: `${hi(ctx.customerName)} ${copy.intro}`,
      footer: `Sent by ${ctx.companyName} because you enquired on our website or WhatsApp.`,
    }),
  }
}

/** `lead_follow_up`: {{1}} name, {{2}} project, {{3}} company. */
export function buildLeadNurtureWhatsAppParameters(ctx: Base & { projectName: string | null }): string[] {
  return [ctx.customerName?.split(' ')[0] || 'there', ctx.projectName ?? 'our projects', ctx.companyName]
}

export function buildVisitReminderEmail(
  ctx: Base & { when: string; reminder: '24h' | '1h'; video?: { url: string | null } | null },
) {
  const soon = ctx.reminder === '1h' ? 'in about an hour' : 'tomorrow'
  const kind = ctx.video ? 'video call' : 'visit'
  const rows: EmailRow[] = [{ label: 'When', value: ctx.when }]
  if (ctx.video) rows.push({ label: 'Video call', value: ctx.video.url ?? 'We will call you on WhatsApp video' })
  return {
    subject: `Reminder: your ${kind} with ${ctx.companyName} ${soon}`,
    ...renderEmailLayout({
      companyName: ctx.companyName,
      heading: `See you ${soon}`,
      intro: `${hi(ctx.customerName)} this is a reminder of your ${kind} with ${ctx.companyName}. If you need to change the time, use the link in your booking confirmation or reply to this email.`,
      rows,
    }),
  }
}

/** `visit_reminder`: {{1}} name, {{2}} company, {{3}} date and time. */
export function buildVisitReminderWhatsAppParameters(ctx: Base & { when: string }): string[] {
  return [ctx.customerName?.split(' ')[0] || 'there', ctx.companyName, ctx.when]
}

export function buildVisitFollowUpEmail(ctx: Base) {
  return {
    subject: `Thanks for your visit · ${ctx.companyName}`,
    ...renderEmailLayout({
      companyName: ctx.companyName,
      heading: 'Thank you for your time',
      intro: `${hi(ctx.customerName)} thank you for visiting ${ctx.companyName}. If you have questions about units, prices or the payment plan, reply to this email. If you couldn't make it, reply and we'll find a new time.`,
    }),
  }
}

/** `visit_follow_up`: {{1}} name, {{2}} company. */
export function buildVisitFollowUpWhatsAppParameters(ctx: Base): string[] {
  return [ctx.customerName?.split(' ')[0] || 'there', ctx.companyName]
}

export type DigestLead = {
  name: string
  heat: 'hot' | 'warm' | 'cold'
  details: string
}

export function buildDailyDigestEmail(ctx: {
  companyName: string
  date: string
  newLeads: DigestLead[]
  visits: { name: string; when: string }[]
  goingCold: DigestLead[]
  agent: { replies: number; handoffs: number } | null
  leadsUrl: string
}) {
  const hot = ctx.newLeads.filter((l) => l.heat === 'hot').length
  const label = (l: DigestLead) => `${l.heat === 'hot' ? '🔥 ' : l.heat === 'warm' ? '• ' : ''}${l.name}`
  return {
    subject: `${ctx.newLeads.length} new leads (${hot} hot), ${ctx.visits.length} visits today · ${ctx.companyName}`,
    ...renderEmailLayout({
      companyName: ctx.companyName,
      heading: `Your leads for ${ctx.date}`,
      intro: ctx.agent
        ? `The AI sales agent sent ${ctx.agent.replies} replies and handed ${ctx.agent.handoffs} chats to the team in the last 24 hours.`
        : null,
      sections: [
        {
          title: `New leads, last 24 hours (${ctx.newLeads.length})`,
          rows: ctx.newLeads.map((l) => ({ label: label(l), value: l.details })),
          empty: 'No new leads.',
        },
        {
          title: `Visits today (${ctx.visits.length})`,
          rows: ctx.visits.map((v) => ({ label: v.name, value: v.when })),
          empty: 'No visits booked today.',
        },
        {
          title: `Going cold: no activity for 3 days (${ctx.goingCold.length})`,
          rows: ctx.goingCold.map((l) => ({ label: label(l), value: l.details })),
          empty: 'Nothing waiting.',
        },
      ],
      cta: { label: 'Open leads', url: ctx.leadsUrl },
      footer: `Daily summary from RealChat for ${ctx.companyName}. Turn it off in Settings > Follow-ups.`,
    }),
  }
}

/**
 * A unit that fits what the buyer asked for has become available. Carries the
 * unit and the price, nothing about other buyers or internal notes.
 */
export function buildUnitMatchEmail(ctx: Base & { unit: string; project: string; price: string; size: string | null; reason: 'NEW_UNIT' | 'AVAILABLE_AGAIN' | 'PRICE_DROP' }) {
  const news =
    ctx.reason === 'PRICE_DROP'
      ? `the price of ${ctx.unit} at ${ctx.project} has come down`
      : ctx.reason === 'AVAILABLE_AGAIN'
        ? `${ctx.unit} at ${ctx.project} is available again`
        : `${ctx.unit} at ${ctx.project} is now available`
  const rows: EmailRow[] = [
    { label: 'Unit', value: ctx.unit },
    { label: 'Project', value: ctx.project },
    ...(ctx.size ? [{ label: 'Size', value: ctx.size }] : []),
    { label: 'Price', value: ctx.price },
  ]
  return {
    subject: `${ctx.reason === 'PRICE_DROP' ? 'New price' : 'Now available'}: ${ctx.unit} · ${ctx.companyName}`,
    ...renderEmailLayout({
      companyName: ctx.companyName,
      heading: 'A unit that fits what you asked for',
      intro: `${hi(ctx.customerName)} good news: ${news}, and it fits what you told us you were looking for. Units like this go quickly. Reply to this email for the payment plan or to book a visit.`,
      rows,
      footer: `Sent by ${ctx.companyName} because you enquired on our website or WhatsApp.`,
    }),
  }
}

/** `unit_available`: {{1}} name, {{2}} unit and project, {{3}} price, {{4}} company. */
export function buildUnitMatchWhatsAppParameters(ctx: Base & { unit: string; project: string; price: string }): string[] {
  return [ctx.customerName?.split(' ')[0] || 'there', `${ctx.unit} at ${ctx.project}`, ctx.price, ctx.companyName]
}
