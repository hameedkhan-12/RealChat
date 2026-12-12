import { renderEmailLayout } from './email-layout'
import type { VisitorConfirmationContext } from './types'

/**
 * Visitor-facing email. It intentionally contains no internal notes, budget,
 * qualification answers or dashboard links.
 */
export function buildVisitorConfirmationEmail(ctx: VisitorConfirmationContext) {
  return {
    subject: `We received your enquiry${ctx.company.name ? ` · ${ctx.company.name}` : ''}`,
    ...renderEmailLayout({
      companyName: ctx.company.name,
      heading: `Thanks${ctx.customerName ? `, ${ctx.customerName}` : ''}!`,
      intro:
        'Your enquiry has reached our team. Someone will follow up using the contact details you provided.',
      rows: [{ label: 'Project of interest', value: ctx.projectName }],
      footer: `This message was sent by ${ctx.company.name} in response to your website enquiry.`,
    }),
  }
}

/** WhatsApp body parameters for the approved `visitor_confirmation` template. */
export function buildVisitorConfirmationWhatsAppParameters(ctx: VisitorConfirmationContext): string[] {
  return [ctx.customerName || 'there', ctx.company.name]
}
