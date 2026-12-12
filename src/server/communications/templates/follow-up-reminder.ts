import { renderEmailLayout, formatInTimezone } from './email-layout'
import { leadDashboardUrl, type FollowUpEmailContext } from './types'

export function buildFollowUpReminderEmail(ctx: FollowUpEmailContext) {
  return {
    subject: `Follow-up due: ${ctx.title}`,
    ...renderEmailLayout({
      companyName: ctx.company.name,
      heading: 'Follow-up reminder',
      intro: 'A follow-up task is due soon. This is a reminder only — the lead is unchanged.',
      rows: [
        { label: 'Follow-up', value: ctx.title },
        { label: 'Lead', value: ctx.customerName || 'Website visitor' },
        { label: 'Project', value: ctx.projectName },
        { label: 'Due', value: formatInTimezone(ctx.dueAt, ctx.company.timezone) },
        ...(ctx.description ? [{ label: 'Details', value: ctx.description }] : []),
      ],
      cta: { label: 'Open lead in RealChat', url: leadDashboardUrl(ctx.company, ctx.leadId) },
    }),
  }
}

/** WhatsApp body parameters for the approved `follow_up_reminder` template. */
export function buildFollowUpWhatsAppParameters(ctx: FollowUpEmailContext): string[] {
  return [
    ctx.title,
    ctx.customerName || 'Website visitor',
    formatInTimezone(ctx.dueAt, ctx.company.timezone),
  ]
}
