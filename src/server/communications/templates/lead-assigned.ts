import { renderEmailLayout } from './email-layout'
import { leadDashboardUrl, type AssignmentEmailContext } from './types'

export function buildLeadAssignedEmail(ctx: AssignmentEmailContext) {
  return {
    subject: `Lead assigned: ${ctx.customerName || 'website visitor'}`,
    ...renderEmailLayout({
      companyName: ctx.company.name,
      heading: 'A lead was assigned',
      intro: 'Ownership of this sales lead was updated.',
      rows: [
        { label: 'Lead', value: ctx.customerName || 'Website visitor' },
        { label: 'Project', value: ctx.projectName },
        { label: 'Budget', value: ctx.budget },
        { label: 'Assigned by', value: ctx.assignedByName || 'System' },
      ],
      cta: { label: 'Open lead in RealChat', url: leadDashboardUrl(ctx.company, ctx.leadId) },
    }),
  }
}

/** WhatsApp body parameters for the approved `lead_assigned` template. */
export function buildLeadAssignedWhatsAppParameters(ctx: AssignmentEmailContext): string[] {
  return [
    ctx.customerName || 'Website visitor',
    ctx.projectName || 'Not specified',
    ctx.assignedByName || 'System',
  ]
}
