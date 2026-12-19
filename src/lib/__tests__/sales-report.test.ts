import { describe, expect, it } from 'vitest'
import { formatChange, formatDuration, plural, share } from '../sales-report'

describe('sales report formatting', () => {
  it.each([
    [null, '–'],
    [0.4, '1 sec'],
    [45, '45 sec'],
    [125, '2 min'],
    [3600, '1 hour'],
    [5400, '1.5 hours'],
    [86_400 * 2, '2 days'],
  ])('formatDuration(%s) = %s', (s, out) => expect(formatDuration(s)).toBe(out))

  it('describes the change against the previous period', () => {
    expect(formatChange(12, 10)).toEqual({ text: '+20%', tone: 'up' })
    expect(formatChange(5, 10)).toEqual({ text: '−50%', tone: 'down' })
    expect(formatChange(10, 10)).toEqual({ text: 'same', tone: 'flat' })
    expect(formatChange(3, 0)).toEqual({ text: 'new', tone: 'up' })
    expect(formatChange(0, 0)).toEqual({ text: '', tone: 'flat' })
  })

  it('shares and plurals are safe for zero', () => {
    expect(share(1, 3)).toBe(33)
    expect(share(5, 0)).toBe(0)
    expect(plural(1, 'visit')).toBe('1 visit')
    expect(plural(0, 'visit')).toBe('0 visits')
  })
})
