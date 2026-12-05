import { describe, it, expect } from 'vitest'
import {
  allowedLeadTransitions,
  isTerminalLeadStatus,
  LEAD_STAGE_LABELS,
  LEAD_STAGES,
} from '@/lib/lead-stages'

describe('lead stage policy', () => {
  it('keeps the documented initial pipeline order', () => {
    expect(LEAD_STAGES).toEqual([
      'NEW',
      'CONTACTED',
      'QUALIFIED',
      'SITE_VISIT_SCHEDULED',
      'SITE_VISIT_COMPLETED',
      'NEGOTIATION',
      'CONVERTED',
      'LOST',
    ])
    expect(LEAD_STAGE_LABELS.SITE_VISIT_SCHEDULED).toBe('Site Visit Scheduled')
  })

  it('allows only the documented forward transitions for agents', () => {
    expect(allowedLeadTransitions('NEW', 'AGENT')).toEqual(['CONTACTED', 'QUALIFIED', 'LOST'])
    expect(allowedLeadTransitions('CONTACTED', 'AGENT')).toEqual(['QUALIFIED', 'LOST'])
    expect(allowedLeadTransitions('QUALIFIED', 'AGENT')).toEqual([
      'SITE_VISIT_SCHEDULED',
      'NEGOTIATION',
      'LOST',
    ])
    expect(allowedLeadTransitions('SITE_VISIT_SCHEDULED', 'AGENT')).toEqual([
      'SITE_VISIT_COMPLETED',
      'LOST',
    ])
    expect(allowedLeadTransitions('SITE_VISIT_COMPLETED', 'AGENT')).toEqual([
      'NEGOTIATION',
      'LOST',
    ])
    expect(allowedLeadTransitions('NEGOTIATION', 'AGENT')).toEqual(['CONVERTED', 'LOST'])
    expect(allowedLeadTransitions('CONVERTED', 'AGENT')).toEqual([])
    expect(allowedLeadTransitions('LOST', 'AGENT')).toEqual([])
  })

  it('lets only an OWNER re-open a terminal lead into an active stage', () => {
    expect(isTerminalLeadStatus('CONVERTED')).toBe(true)
    expect(isTerminalLeadStatus('LOST')).toBe(true)
    expect(isTerminalLeadStatus('NEGOTIATION')).toBe(false)
    expect(allowedLeadTransitions('CONVERTED', 'OWNER')).toEqual(['CONTACTED', 'QUALIFIED'])
    expect(allowedLeadTransitions('LOST', 'OWNER')).toEqual(['CONTACTED', 'QUALIFIED'])
  })
})
