import { describe, expect, it } from 'vitest'
import {
  PaymentPlanInputSchema,
  buildSchedule,
  formatMoney,
  isLikelyBot,
  pkrInWords,
  scheduleTotal,
} from '@/lib/payment-plans'
import { waNumber } from '@/components/dashboard/leads/payment-plans'

describe('payment-plan schedule', () => {
  it('builds down payment, installments and possession that add up exactly', () => {
    const rows = buildSchedule({ totalPrice: 25_000_000, downPaymentPct: 20, possessionPct: 10, installments: 36, frequency: 'MONTHLY' })
    expect(rows.map((r) => r.label)).toEqual(['Down payment', '36 monthly installments', 'On possession'])
    expect(rows[0]!.amount).toBe(5_000_000 + (17_500_000 - Math.floor(17_500_000 / 36) * 36))
    expect(rows[1]).toMatchObject({ count: 36, amount: Math.floor(17_500_000 / 36), due: 'Over 36 months' })
    expect(scheduleTotal(rows)).toBe(25_000_000)
  })

  it('handles odd prices, quarterly plans and no possession payment', () => {
    for (const total of [9_999_999, 12_345_677, 1_000_003]) {
      const rows = buildSchedule({ totalPrice: total, downPaymentPct: 25, possessionPct: 0, installments: 7, frequency: 'QUARTERLY' })
      expect(scheduleTotal(rows)).toBe(total)
      expect(rows.map((r) => r.label)).toEqual(['Down payment', '7 quarterly installments'])
    }
  })

  it('puts everything in the down payment with no installments', () => {
    const rows = buildSchedule({ totalPrice: 5_000_000, downPaymentPct: 100, possessionPct: 50, installments: 12, frequency: 'MONTHLY' })
    expect(rows).toEqual([{ label: 'Down payment', due: 'On booking', amount: 5_000_000, count: 1 }])
  })

  it('validates that the rows match the price', () => {
    const installments = buildSchedule({ totalPrice: 10_000_000, downPaymentPct: 10, possessionPct: 0, installments: 10, frequency: 'MONTHLY' })
    expect(PaymentPlanInputSchema.safeParse({ title: 'Unit 7', totalPrice: 10_000_000, installments }).success).toBe(true)
    const bad = PaymentPlanInputSchema.safeParse({ title: 'Unit 7', totalPrice: 10_000_001, installments })
    expect(bad.success).toBe(false)
    expect(bad.error!.issues[0]!.path).toEqual(['installments'])
  })
})

describe('formatting', () => {
  it('formats PKR and says it in crore and lakh', () => {
    expect(formatMoney(25_000_000)).toBe('PKR 25,000,000')
    expect(pkrInWords(25_000_000)).toBe('2.5 crore')
    expect(pkrInWords(4_500_000)).toBe('45 lakh')
    expect(pkrInWords(50_000)).toBeNull()
    expect(pkrInWords(25_000_000, 'USD')).toBeNull()
  })

  it('turns Pakistani numbers into wa.me form', () => {
    expect(waNumber('0300-1234567')).toBe('923001234567')
    expect(waNumber('+92 300 1234567')).toBe('923001234567')
    expect(waNumber('0092 300 1234567')).toBe('923001234567')
    expect(waNumber('123')).toBeNull()
    expect(waNumber(null)).toBeNull()
  })
})

describe('crawler filter', () => {
  it('skips link-preview bots and empty agents but counts phones', () => {
    expect(isLikelyBot('WhatsApp/2.23.20.0 A')).toBe(true)
    expect(isLikelyBot('facebookexternalhit/1.1')).toBe(true)
    expect(isLikelyBot('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true)
    expect(isLikelyBot('')).toBe(true)
    expect(isLikelyBot('Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36')).toBe(false)
    expect(isLikelyBot('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe(false)
  })
})
