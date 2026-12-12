export type CompanyContext = {
  name: string
  timezone: string
  /** Absolute app URL, e.g. https://app.example.com */
  dashboardBaseUrl: string
}

export type LeadContact = {
  name: string | null
  email: string | null
  phone: string | null
}

export type LeadEmailContext = {
  company: CompanyContext
  leadId: string
  customer: LeadContact
  projectName: string | null
  budget: string | null
  requirements: string[]
  capturedAt: Date
}

export type AssignmentEmailContext = {
  company: CompanyContext
  leadId: string
  customerName: string | null
  projectName: string | null
  budget: string | null
  assignedByName: string | null
}

export type FollowUpEmailContext = {
  company: CompanyContext
  leadId: string
  title: string
  description: string | null
  customerName: string | null
  projectName: string | null
  dueAt: Date
}

export type VisitorConfirmationContext = {
  company: CompanyContext
  customerName: string | null
  projectName: string | null
}

export function leadDashboardUrl(company: CompanyContext, leadId: string): string {
  return `${company.dashboardBaseUrl.replace(/\/$/, '')}/leads/${leadId}`
}
