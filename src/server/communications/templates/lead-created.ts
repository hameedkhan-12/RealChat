import { renderEmailLayout, formatInTimezone } from './email-layout'
import { leadDashboardUrl, type LeadEmailContext } from './types'

export function buildLeadCreatedEmail(ctx: LeadEmailContext) {
  const rows = [
    { label: 'Customer', value: ctx.customer.name || 'Not provided' },
    { label: 'Phone', value: ctx.customer.phone },
    { label: 'Email', value: ctx.customer.email },
    { label: 'Project', value: ctx.projectName },
    ...(ctx.requirements.length ? [{ label: 'Requirements', value: ctx.requirements.join(' · ') }] : []),
    { label: 'Budget', value: ctx.budget },
    { label: 'Captured', value: formatInTimezone(ctx.capturedAt, ctx.company.timezone) },
  ]

  return {
    subject: `New lead: ${ctx.customer.name || ctx.customer.phone || ctx.customer.email || 'website visitor'}${ctx.projectName ? ` (${ctx.projectName})` : ''}`,
    ...renderEmailLayout({
      companyName: ctx.company.name,
      heading: 'New lead from your website',
      intro: 'A conversation on your website produced a new sales lead.',
      rows,
      cta: { label: 'Open lead in RealChat', url: leadDashboardUrl(ctx.company, ctx.leadId) },
    }),
  }
}

/** WhatsApp body parameters for the approved `lead_alert` template. */
export function buildLeadCreatedWhatsAppParameters(ctx: LeadEmailContext): string[] {
  return [
    ctx.customer.name || ctx.customer.phone || ctx.customer.email || 'Website visitor',
    ctx.projectName || 'Not specified',
    ctx.budget || 'Not specified',
    ctx.customer.phone || ctx.customer.email || 'Contact in dashboard',
  ]
}
