import { describe, expect, it } from 'vitest'
import { compareRows, inboxKey, parseInboxStatus, rowMatches, type InboxRow } from '@/lib/inbox'

const r = (id: string, at: string, extra: Partial<InboxRow> = {}): InboxRow => ({
  id,
  status: 'LIVE',
  createdAt: at,
  lastActivityAt: at,
  customer: { id: 'c', name: 'Sana Khan', email: 'sana@example.com', phone: '923001112233' },
  assignedToUserId: null,
  latestMessage: null,
  project: null,
  qualificationStatus: null,
  ...extra,
})

describe('inbox helpers', () => {
  it('keys filters case- and space-insensitively', () => {
    expect(inboxKey(undefined, '  Sana ')).toBe('ALL|sana')
    expect(inboxKey('LIVE', '')).toBe('LIVE|')
  })

  it('parses only known statuses', () => {
    expect(parseInboxStatus('LIVE')).toBe('LIVE')
    expect(parseInboxStatus('live')).toBeUndefined()
    expect(parseInboxStatus(undefined)).toBeUndefined()
  })

  it('matches by status and by name, email or phone', () => {
    const row = r('1', '2026-12-16T00:00:00.000Z')
    expect(rowMatches(row, 'LIVE', 'khan')).toBe(true)
    expect(rowMatches(row, 'LIVE', '1112')).toBe(true)
    expect(rowMatches(row, 'CLOSED', '')).toBe(false)
    expect(rowMatches(row, undefined, 'zz')).toBe(false)
  })

  it('orders newest activity first, then by id', () => {
    const rows = [r('b', '2026-12-16T01:00:00.000Z'), r('c', '2026-12-16T02:00:00.000Z'), r('a', '2026-12-16T01:00:00.000Z')]
    expect(rows.sort(compareRows).map((x) => x.id)).toEqual(['c', 'a', 'b'])
  })
})
