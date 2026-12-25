import { describe, expect, it } from 'vitest'
import { buyerCountry, clocksDiffer, localizeSlots, localizeStart, visitWhen, visitWhenForTeam, zoneLabel } from '@/lib/overseas'
import { phoneKey } from '@/lib/contact-keys'

describe('buyerCountry', () => {
  it('names the country of a foreign number and ignores Pakistani and unknown ones', () => {
    expect(buyerCountry(phoneKey('+971 50 123 4567'))).toEqual({ name: 'UAE', timeZone: 'Asia/Dubai' })
    expect(buyerCountry(phoneKey('0044 7700 900123'))?.name).toBe('UK')
    expect(buyerCountry(phoneKey('+1 415 555 0100'))).toEqual({ name: 'USA or Canada', timeZone: null })
    expect(buyerCountry(phoneKey('+353 85 123 4567'))?.name).toBe('Ireland')
    expect(buyerCountry(phoneKey('0300 1234567'))).toBeNull()
    expect(buyerCountry(phoneKey('+92 300 1234567'))).toBeNull()
    // A local landline written without the country code is not a buyer abroad.
    expect(buyerCountry(phoneKey('042 35761234'))).toBeNull()
    expect(buyerCountry(null)).toBeNull()
  })
})

describe('visit times on two clocks', () => {
  // 15:00 in Karachi (UTC+5) is 14:00 in Dubai and 10:00 in London (winter).
  const at = new Date('2027-01-08T10:00:00Z')

  it('tells when two zones read differently', () => {
    expect(clocksDiffer(at, 'Asia/Karachi', 'Asia/Dubai')).toBe(true)
    expect(clocksDiffer(at, 'Asia/Karachi', 'Asia/Karachi')).toBe(false)
    expect(clocksDiffer(at, 'Asia/Karachi', null)).toBe(false)
    expect(zoneLabel('Asia/Karachi')).toBe('Pakistan time')
    expect(zoneLabel('America/New_York')).toBe('New York time')
  })

  it('puts the buyer clock first for them and the office clock first for the team', () => {
    expect(visitWhen(at, 'Asia/Karachi', 'Asia/Dubai')).toBe('Fri 8 Jan, 2:00 pm your time (3:00 pm Pakistan time)')
    expect(visitWhen(at, 'Asia/Karachi', 'Asia/Karachi')).toBe('Fri 8 Jan, 3:00 pm')
    expect(visitWhen(at, 'Asia/Karachi', null)).toBe('Fri 8 Jan, 3:00 pm')
    expect(visitWhenForTeam(at, 'Asia/Karachi', 'Europe/London')).toBe('Fri 8 Jan, 3:00 pm (10:00 am London time)')
  })

  it('re-labels slots on the visitor clock and day, keeping the office time', () => {
    const slot = { start: '2027-01-08T19:30:00.000Z', end: '2027-01-08T20:00:00.000Z', startLocal: '12:30 AM', endLocal: '01:00 AM', dateLocal: '2027-01-09' }
    const [london] = localizeSlots([slot], 'Asia/Karachi', 'Europe/London')
    expect(london).toMatchObject({ startLocal: '7:30 pm', endLocal: '8:00 pm', dateLocal: '2027-01-08', officeLocal: '12:30 am Pakistan time' })
    expect(localizeSlots([slot], 'Asia/Karachi', 'Asia/Karachi')[0]).toBe(slot)
    expect(localizeStart(slot.start, 'Asia/Karachi', 'Asia/Dubai')).toEqual({ date: '2027-01-08', time: '11:30 pm', officeLocal: '12:30 am Pakistan time' })
    expect(localizeStart(slot.start, 'Asia/Karachi', undefined)).toBeNull()
  })
})
