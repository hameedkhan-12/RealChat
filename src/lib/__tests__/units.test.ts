import { describe, expect, it } from 'vitest'
import { floorText, isAvailable, parseAmount, UnitInputSchema, unitTitle } from '../units'

describe('parseAmount', () => {
  it.each([
    ['2.5 crore', 25_000_000],
    ['2.5cr', 25_000_000],
    ['1 Karor', 10_000_000],
    ['90 lakh', 9_000_000],
    ['45 lac', 4_500_000],
    ['3.5 million', 3_500_000],
    ['PKR 25,000,000', 25_000_000],
    ['Rs. 90 lakh', 9_000_000],
    ['1 arab', 1_000_000_000],
    ['500k', 500_000],
    [25_000_000, 25_000_000],
  ])('%s → %s', (input, out) => expect(parseAmount(input)).toBe(out))

  it.each(['', 'soon', '2 crore 50 lakh', '-5', '0', 'crore', null, undefined, Number.NaN])('rejects %s', (input) =>
    expect(parseAmount(input as string)).toBeNull()
  )
})

describe('units', () => {
  it('validates a unit and turns blanks into nulls', () => {
    const u = UnitInputSchema.parse({ code: ' B-704 ', price: '2.5 crore', size: '', floorPlanUrl: '' })
    expect(u).toMatchObject({ code: 'B-704', kind: 'Apartment', price: 25_000_000, size: null, floorPlanUrl: null, status: 'AVAILABLE' })
    expect(UnitInputSchema.safeParse({ code: 'A', price: 'free' }).success).toBe(false)
    expect(UnitInputSchema.safeParse({ code: 'A', price: 1, floorPlanUrl: 'javascript:alert(1)' }).success).toBe(false)
    expect(UnitInputSchema.safeParse({ code: 'A', price: 1, floorPlanUrl: 'http://example.com/a.png' }).success).toBe(false)
  })

  it('treats a hold that has run out as available', () => {
    const now = new Date('2026-12-19T10:00:00Z')
    expect(isAvailable({ status: 'AVAILABLE', heldUntil: null }, now)).toBe(true)
    expect(isAvailable({ status: 'ON_HOLD', heldUntil: '2026-12-19T09:00:00Z' }, now)).toBe(true)
    expect(isAvailable({ status: 'ON_HOLD', heldUntil: '2026-12-20T09:00:00Z' }, now)).toBe(false)
    expect(isAvailable({ status: 'SOLD', heldUntil: null }, now)).toBe(false)
  })

  it('names a unit the way a buyer reads it', () => {
    expect(unitTitle({ code: 'B-704', kind: 'Apartment', bedrooms: 2, block: 'Tower B', floor: '7th' })).toBe('2-bed Apartment B-704, Tower B, 7th floor')
    expect(unitTitle({ code: 'P-112', kind: 'Plot', bedrooms: null, block: null, floor: null })).toBe('Plot P-112')
    expect(floorText('Ground')).toBe('Ground floor')
    expect(floorText('7')).toBe('floor 7')
    expect(floorText('Floor 3')).toBe('Floor 3')
  })
})
