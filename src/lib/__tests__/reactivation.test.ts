import { describe, expect, it } from 'vitest'
import { companyName, defaultSource, isStopReply, resolveVariable, toWaId } from '../reactivation'

describe('toWaId', () => {
  it.each([
    ['0300 1234567', '923001234567'],
    ['03001234567', '923001234567'],
    ['300-1234567', '923001234567'],
    ['+92 300 1234567', '923001234567'],
    ['0092 300 1234567', '923001234567'],
    ['+971 50 123 4567', '971501234567'],
  ])('%s → %s', (input, out) => expect(toWaId(input)).toBe(out))

  it.each([null, undefined, '', '12345', 'not a phone', '+1234567890123456'])('rejects %s', (input) =>
    expect(toWaId(input as string | null)).toBeNull(),
  )
})

describe('isStopReply', () => {
  it.each(['STOP', 'stop.', 'Unsubscribe', 'opt out', 'Band karo', 'mat bhejo!', 'nahi chahiye', 'بند کرو'])(
    'treats %s as an opt-out',
    (t) => expect(isStopReply(t)).toBe(true),
  )
  it.each(['', null, "don't stop sending", 'stop by tomorrow at 5', 'Yes still looking', 'Kya price hai?'])(
    'does not treat %s as an opt-out',
    (t) => expect(isStopReply(t)).toBe(false),
  )
})

describe('resolveVariable', () => {
  const ctx = { customerName: '  Ali Raza ', companyName: 'Acme Estates', projectName: null }
  it('fills from the lead and never returns blank', () => {
    expect(resolveVariable('first_name', ctx)).toBe('Ali')
    expect(resolveVariable('full_name', ctx)).toBe('Ali Raza')
    expect(resolveVariable('company', ctx)).toBe('Acme Estates')
    expect(resolveVariable('project', ctx)).toBe('a property')
    expect(resolveVariable('first_name', { ...ctx, customerName: null })).toBe('there')
    expect(resolveVariable('text: DHA Phase 6 ', ctx)).toBe('DHA Phase 6')
    expect(resolveVariable('text:  ', ctx)).toBe('-')
    expect(resolveVariable('unknown', ctx)).toBe('-')
  })
})

describe('defaultSource', () => {
  it('guesses by name or position', () => {
    expect(defaultSource('1')).toBe('first_name')
    expect(defaultSource('customer_name')).toBe('first_name')
    expect(defaultSource('2')).toBe('company')
    expect(defaultSource('business')).toBe('company')
    expect(defaultSource('3')).toBe('project')
  })
})

describe('companyName', () => {
  it('prefers the chosen workspace name over the website name', () => {
    expect(companyName('Skyline Realty', 'skylinerealty.pk')).toBe('Skyline Realty')
    expect(companyName('Hameed Khan workspace', 'skylinerealty.pk')).toBe('skylinerealty.pk')
    expect(companyName('  ', 'skylinerealty.pk')).toBe('skylinerealty.pk')
    expect(companyName(null, 'skylinerealty.pk')).toBe('skylinerealty.pk')
  })
})
