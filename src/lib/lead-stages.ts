import type { LeadStatus } from '@prisma/client'

/** Ordered sales stages used by the dashboard pipeline. Client-safe. */
export const LEAD_STAGES: LeadStatus[] = [
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'SITE_VISIT_SCHEDULED',
  'SITE_VISIT_COMPLETED',
  'NEGOTIATION',
  'CONVERTED',
  'LOST',
]

export const LEAD_STAGE_LABELS: Record<LeadStatus, string> = {
  NEW: 'New',
  CONTACTED: 'Contacted',
  QUALIFIED: 'Qualified',
  SITE_VISIT_SCHEDULED: 'Site Visit Scheduled',
  SITE_VISIT_COMPLETED: 'Site Visit Completed',
  NEGOTIATION: 'Negotiation',
  CONVERTED: 'Converted',
  LOST: 'Lost',
}

/**
 * Server-side transition policy. Keeping this as data (not UI state) means the
 * board, API and tests all validate the same rules.
 */
export const LEAD_STAGE_TRANSITIONS: Record<LeadStatus, LeadStatus[]> = {
  NEW: ['CONTACTED', 'QUALIFIED', 'LOST'],
  CONTACTED: ['QUALIFIED', 'LOST'],
  QUALIFIED: ['SITE_VISIT_SCHEDULED', 'NEGOTIATION', 'LOST'],
  SITE_VISIT_SCHEDULED: ['SITE_VISIT_COMPLETED', 'LOST'],
  SITE_VISIT_COMPLETED: ['NEGOTIATION', 'LOST'],
  NEGOTIATION: ['CONVERTED', 'LOST'],
  CONVERTED: [],
  LOST: [],
}

/** An OWNER may re-open a terminal lead into an active stage only. */
export const OWNER_REOPEN_TARGETS: LeadStatus[] = ['CONTACTED', 'QUALIFIED']

export function isTerminalLeadStatus(status: LeadStatus): boolean {
  return status === 'CONVERTED' || status === 'LOST'
}

export function allowedLeadTransitions(
  from: LeadStatus,
  role: 'OWNER' | 'AGENT'
): LeadStatus[] {
  const normal = LEAD_STAGE_TRANSITIONS[from] ?? []
  if (isTerminalLeadStatus(from) && role === 'OWNER') {
    return [...normal, ...OWNER_REOPEN_TARGETS]
  }
  return normal
}
