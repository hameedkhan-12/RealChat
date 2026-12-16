import { describe, expect, it } from 'vitest'
import { LAPSED_PLAN, PLANS, planErrorText, resolvePlan } from '@/lib/plans'
import { isWebsiteHost, normalizeWebsiteHost } from '@/lib/origins'

const DAY = 86_400_000
const now = new Date('2026-12-15T12:00:00Z')
const row = (over: Partial<Parameters<typeof resolvePlan>[0]> = {}) => ({
  plan: 'TRIAL' as const,
  subscriptionStatus: 'TRIALING' as const,
  trialEndsAt: null,
  currentPeriodEnd: null,
  ...over,
})

describe('resolvePlan', () => {
  it('gives trial limits with whole days left, rounding up', () => {
    const state = resolvePlan(row({ trialEndsAt: new Date(now.getTime() + 2.2 * DAY) }), now)
    expect(state).toMatchObject({ lapsed: false, trialDaysLeft: 3, plan: PLANS.TRIAL })
    expect(resolvePlan(row({ trialEndsAt: new Date(now.getTime() + 60_000) }), now).trialDaysLeft).toBe(1)
  })

  it('lapses when the trial has ended or the plan is cancelled', () => {
    expect(resolvePlan(row({ trialEndsAt: now }), now)).toMatchObject({ lapsed: true, plan: LAPSED_PLAN, tier: 'TRIAL', trialDaysLeft: null })
    expect(resolvePlan(row({ plan: 'GROWTH', subscriptionStatus: 'CANCELED' }), now)).toMatchObject({ lapsed: true, tier: 'GROWTH' })
  })

  it('treats a trial without an end date as open-ended', () => {
    expect(resolvePlan(row(), now)).toMatchObject({ lapsed: false, trialDaysLeft: null, plan: PLANS.TRIAL })
  })

  it('keeps paid plans, also while payment is late', () => {
    expect(resolvePlan(row({ plan: 'STARTER', subscriptionStatus: 'ACTIVE' }), now).plan).toBe(PLANS.STARTER)
    expect(resolvePlan(row({ plan: 'AGENCY', subscriptionStatus: 'PAST_DUE' }), now)).toMatchObject({ lapsed: false, plan: PLANS.AGENCY })
  })

  it('pauses every paid feature and limit when lapsed', () => {
    expect(Object.values(LAPSED_PLAN.limits).every((v) => v === 0)).toBe(true)
    expect(Object.values(LAPSED_PLAN.features).some(Boolean)).toBe(false)
  })
})

describe('plan helpers', () => {
  it('maps plan error codes to friendly text', () => {
    expect(planErrorText('PLAN_LIMIT')).toMatch(/limit/)
    expect(planErrorText('PLAN_FEATURE')).toMatch(/plan/)
    expect(planErrorText('VALIDATION')).toBeNull()
    expect(planErrorText(undefined)).toBeNull()
  })

  it('normalises what people type as their website', () => {
    expect(normalizeWebsiteHost(' https://www.Skyline.com.pk/contact?x=1 ')).toBe('skyline.com.pk')
    expect(normalizeWebsiteHost('http://homes.example.com:8080')).toBe('homes.example.com')
    expect(isWebsiteHost('skyline.com.pk')).toBe(true)
    expect(isWebsiteHost('localhost')).toBe(false)
    expect(isWebsiteHost('-bad.com')).toBe(false)
    expect(isWebsiteHost('not a site')).toBe(false)
  })
})
