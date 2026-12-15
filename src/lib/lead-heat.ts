/**
 * A simple, explainable lead score for prioritising calls: reachable, knows
 * what they want, can afford it, wants it soon, or already booked.
 */
export type LeadHeatInput = {
  phone?: string | null
  email?: string | null
  project?: string | null
  budget?: string | null
  timeline?: string | null
  propertyType?: string | null
  hasBooking?: boolean
}

const SOON = /(immediate|asap|urgent|now|this (week|month)|next (week|month)|\b[1-3]\s*months?\b|week|abhi|jaldi|foran|فوری|جلد)/i

export function leadHeatScore(lead: LeadHeatInput): number {
  let score = 0
  if (lead.phone?.trim()) score += 2
  if (lead.email?.trim()) score += 1
  if (lead.project?.trim()) score += 2
  if (lead.budget?.trim()) score += 1
  if (lead.propertyType?.trim()) score += 1
  if (lead.timeline && SOON.test(lead.timeline)) score += 2
  if (lead.hasBooking) score += 3
  return score
}

export function leadHeat(lead: LeadHeatInput): 'hot' | 'warm' | 'cold' {
  const score = leadHeatScore(lead)
  return score >= 6 ? 'hot' : score >= 3 ? 'warm' : 'cold'
}
