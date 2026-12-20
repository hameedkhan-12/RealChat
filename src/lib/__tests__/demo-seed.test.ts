import { describe, it, expect } from 'vitest'
import { buildDemoPlan, demoRefusal, pktAt } from '@/lib/demo-seed'
import { LEAD_STAGE_TRANSITIONS } from '@/lib/lead-stages'
import { scheduleTotal } from '@/lib/payment-plans'

const NOW = new Date('2026-12-20T09:00:00Z') // 2 pm in Karachi
const plan = buildDemoPlan(NOW)

describe('demoRefusal', () => {
  const local = 'postgresql://u:p@localhost:5432/realchat'
  it('allows a local database', () => {
    expect(demoRefusal({ databaseUrl: local, nodeEnv: 'development', force: false })).toBeNull()
    expect(demoRefusal({ databaseUrl: 'postgresql://u:p@127.0.0.1/x', nodeEnv: undefined, force: false })).toBeNull()
  })
  it('refuses a remote database unless forced', () => {
    const remote = 'postgresql://u:p@ep-cool-1.ap-southeast-1.aws.neon.tech/db'
    expect(demoRefusal({ databaseUrl: remote, nodeEnv: 'development', force: false })).toMatch(/not a local database/)
    expect(demoRefusal({ databaseUrl: remote, nodeEnv: 'development', force: true })).toBeNull()
  })
  it('always refuses production and a missing or broken URL', () => {
    expect(demoRefusal({ databaseUrl: local, nodeEnv: 'production', force: true })).toMatch(/production/)
    expect(demoRefusal({ databaseUrl: undefined, nodeEnv: 'development', force: false })).toMatch(/not set/)
    expect(demoRefusal({ databaseUrl: 'nope', nodeEnv: 'development', force: false })).toMatch(/not a valid URL/)
  })
})

describe('pktAt', () => {
  it('gives wall-clock times in Pakistan, across the date line', () => {
    expect(pktAt(NOW, 0, 15).toISOString()).toBe('2026-12-20T10:00:00.000Z')
    expect(pktAt(NOW, 1, 11).toISOString()).toBe('2026-12-21T06:00:00.000Z')
    // 11 pm UTC on the 19th is already the 20th in Karachi.
    expect(pktAt(new Date('2026-12-19T23:00:00Z'), 0, 9).toISOString()).toBe('2026-12-20T04:00:00.000Z')
  })
})

describe('buildDemoPlan', () => {
  it('is the same for the same moment', () => {
    expect(JSON.stringify(buildDemoPlan(NOW))).toBe(JSON.stringify(plan))
  })

  it('moves every lead only along allowed stage changes, forward in time', () => {
    const leads = plan.people.filter((p) => p.stages.length)
    expect(new Set(leads.map((p) => p.stages.at(-1)!.status))).toEqual(
      new Set(['NEW', 'CONTACTED', 'QUALIFIED', 'SITE_VISIT_SCHEDULED', 'SITE_VISIT_COMPLETED', 'NEGOTIATION', 'CONVERTED', 'LOST'])
    )
    for (const p of leads) {
      expect(p.stages[0].status).toBe('NEW')
      for (let i = 1; i < p.stages.length; i++) {
        expect(LEAD_STAGE_TRANSITIONS[p.stages[i - 1].status]).toContain(p.stages[i].status)
        expect(p.stages[i].at.getTime()).toBeGreaterThanOrEqual(p.stages[i - 1].at.getTime())
      }
      expect(p.stages.at(-1)!.at.getTime()).toBeLessThanOrEqual(NOW.getTime())
      if (p.stages.at(-1)!.status === 'LOST') expect(p.lostReason).toBeTruthy()
    }
  })

  it('never double-books a confirmed visit (the database forbids it)', () => {
    const confirmed = plan.people.flatMap((p) => p.bookings).filter((b) => b.status === 'CONFIRMED').map((b) => b.startsAt.getTime()).sort()
    for (let i = 1; i < confirmed.length; i++) expect(confirmed[i] - confirmed[i - 1]).toBeGreaterThanOrEqual(3_600_000)
    const kinds = plan.people.flatMap((p) => p.bookings).map((b) => (b.status === 'CONFIRMED' ? (b.startsAt < NOW ? 'needs-outcome' : 'upcoming') : b.status))
    expect(new Set(kinds)).toEqual(new Set(['needs-outcome', 'upcoming', 'COMPLETED', 'NO_SHOW']))
  })

  it('holds and sells units only to people who are leads, and keys are unique', () => {
    const leadKeys = new Set(plan.people.filter((p) => p.stages.length).map((p) => p.key))
    expect(new Set(plan.people.map((p) => p.key)).size).toBe(plan.people.length)
    for (const project of plan.projects) {
      expect(new Set(project.units.map((u) => u.code)).size).toBe(project.units.length)
      for (const u of project.units) {
        if (u.heldFor) expect(leadKeys).toContain(u.heldFor)
        if (u.soldTo) {
          expect(leadKeys).toContain(u.soldTo)
          expect(plan.people.find((p) => p.key === u.soldTo)!.stages.at(-1)!.status).toBe('CONVERTED')
        }
      }
    }
  })

  it('has a payment plan whose schedule adds up and a chat flow that shows its own values', () => {
    const pp = plan.people.find((p) => p.paymentPlan)!.paymentPlan!
    expect(scheduleTotal(pp.installments)).toBe(pp.totalPrice)
    const keys = new Set(plan.flow.map((s) => s.key))
    for (const step of plan.flow) {
      for (const o of step.options) {
        expect(o.value).toBe(o.label)
        if (o.nextStepKey && o.nextStepKey !== '__end') expect(keys).toContain(o.nextStepKey)
      }
    }
    expect(plan.flow.some((s) => s.options.some((o) => o.nextStepKey === '__end'))).toBe(true)
  })

  it('spreads conversations over the last 30 days', () => {
    const days = plan.people.map((p) => (NOW.getTime() - p.startedAt.getTime()) / 86_400_000)
    expect(Math.max(...days)).toBeLessThanOrEqual(31)
    expect(days.filter((d) => d < 7).length).toBeGreaterThan(8)
    expect(days.filter((d) => d >= 7 && d < 14).length).toBeGreaterThan(4)
  })
})
