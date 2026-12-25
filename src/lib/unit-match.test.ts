import { describe, expect, it } from 'vitest'
import { matchScore, parseBudgetRange, priceFits, wantedBedrooms, wantedKind } from './unit-match'

const CR = 10_000_000
const LAKH = 100_000

describe('parseBudgetRange', () => {
  it('reads the ranges the chat offers', () => {
    expect(parseBudgetRange('1 to 3 crore')).toEqual({ min: CR, max: 3 * CR })
    expect(parseBudgetRange('Under 1 crore')).toEqual({ min: null, max: CR })
    expect(parseBudgetRange('Above 3 crore')).toEqual({ min: 3 * CR, max: null })
    expect(parseBudgetRange('2-3 cr')).toEqual({ min: 2 * CR, max: 3 * CR })
    expect(parseBudgetRange('50 lakh to 1 crore')).toEqual({ min: 50 * LAKH, max: CR })
    expect(parseBudgetRange('PKR 25,000,000')).toEqual({ min: 17_500_000, max: 25_000_000 })
    expect(parseBudgetRange('3 crore+')).toEqual({ min: 3 * CR, max: null })
  })
  it('gives up on words it cannot read', () => {
    expect(parseBudgetRange('depends on the plan')).toBeNull()
    expect(parseBudgetRange('')).toBeNull()
  })
})

describe('priceFits', () => {
  it('allows a little stretch', () => {
    expect(priceFits(1.05 * CR, { min: null, max: CR })).toBe(true)
    expect(priceFits(1.2 * CR, { min: null, max: CR })).toBe(false)
    expect(priceFits(2.7 * CR, { min: 3 * CR, max: null })).toBe(true)
    expect(priceFits(2 * CR, { min: 3 * CR, max: null })).toBe(false)
  })
})

describe('kind and bedrooms', () => {
  it('reads loose wording', () => {
    expect(wantedKind('2 bed flat')).toBe('apartment')
    expect(wantedKind('10 marla plot')).toBe('plot')
    expect(wantedKind('Residential')).toBeNull()
    expect(wantedBedrooms('2 bed flat')).toBe(2)
    expect(wantedBedrooms('3BHK')).toBe(3)
  })
})

describe('matchScore', () => {
  const unit = { projectId: 'p1', kind: 'Apartment', bedrooms: 2, price: 2.25 * CR }
  it('matches on project and budget, and scores a better fit higher', () => {
    const loose = matchScore(unit, { projectId: 'p1', budget: null, propertyType: null })
    const tight = matchScore(unit, { projectId: 'p1', budget: '1 to 3 crore', propertyType: '2 bed apartment' })
    expect(loose).not.toBeNull()
    expect(tight!).toBeGreaterThan(loose!)
  })
  it('refuses other projects, budgets, kinds and bedroom counts', () => {
    expect(matchScore(unit, { projectId: 'p2', budget: null, propertyType: null })).toBeNull()
    expect(matchScore(unit, { projectId: null, budget: 'Under 1 crore', propertyType: null })).toBeNull()
    expect(matchScore(unit, { projectId: null, budget: '2 to 3 crore', propertyType: 'plot' })).toBeNull()
    expect(matchScore(unit, { projectId: null, budget: '2 to 3 crore', propertyType: '3 bed' })).toBeNull()
  })
  it('never matches a buyer with no project and no readable budget', () => {
    expect(matchScore(unit, { projectId: null, budget: 'flexible', propertyType: 'apartment' })).toBeNull()
  })
})
