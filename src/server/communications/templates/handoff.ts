import { renderEmailLayout, formatInTimezone } from './email-layout'

export function buildHandoffEmail(input: {
  companyName: string
  timezone: string
  customerName: string | null
  customerContact: string | null
  requestedAt: Date
  dashboardUrl: string
}) {
  return {
    subject: 'Visitor requested a human agent',
    ...renderEmailLayout({
      companyName: input.companyName,
      heading: 'Human handoff requested',
      intro: 'A website visitor asked to speak with a person.',
      rows: [
        { label: 'Customer', value: input.customerName || 'Not provided' },
        { label: 'Contact', value: input.customerContact },
        { label: 'Requested', value: formatInTimezone(input.requestedAt, input.timezone) },
      ],
      cta: { label: 'Open conversation in RealChat', url: input.dashboardUrl },
    }),
  }
}
