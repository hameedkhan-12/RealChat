import { describe, it, expect } from 'vitest'
import { leadFiltersQuery, parseLeadFilters } from '@/lib/leads-list'

describe('lead list filters', () => {
  it('reads known values and ignores the rest', () => {
    const f = parseLeadFilters({
      q: '  Bilal ',
      stage: 'NEGOTIATION',
      agent: 'me',
      channel: 'WHATSAPP',
      overdue: '1',
      abroad: '1',
      sort: 'oldest',
    })
    expect(f).toEqual({ q: 'Bilal', stage: 'NEGOTIATION', agent: 'me', channel: 'WHATSAPP', overdue: true, abroad: true, sort: 'oldest' })

    expect(parseLeadFilters({ stage: 'DROP TABLE', agent: 'someone', channel: 'SMS', overdue: 'yes', sort: 'price' })).toEqual({
      q: '',
      stage: null,
      agent: null,
      channel: null,
      overdue: false,
      abroad: false,
      sort: 'activity',
    })
    expect(parseLeadFilters({ agent: '1af33843-e314-4c3e-ba0c-92ea0c912859' }).agent).toBe('1af33843-e314-4c3e-ba0c-92ea0c912859')
    expect(parseLeadFilters({ q: ['first', 'second'] }).q).toBe('first')
    expect(parseLeadFilters({ q: 'x'.repeat(300) }).q).toHaveLength(100)
  })

  it('writes an address without defaults that reads back the same', () => {
    expect(leadFiltersQuery(parseLeadFilters({}))).toBe('')
    const f = parseLeadFilters({ q: 'Bilal Ahmed', stage: 'QUALIFIED', agent: 'none', overdue: '1', abroad: '1', sort: 'newest' })
    const query = leadFiltersQuery(f)
    expect(query).toBe('?q=Bilal+Ahmed&stage=QUALIFIED&agent=none&overdue=1&abroad=1&sort=newest')
    expect(parseLeadFilters(Object.fromEntries(new URLSearchParams(query.slice(1))))).toEqual(f)
  })
})
