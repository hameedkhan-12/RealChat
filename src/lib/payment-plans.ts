/**
 * Payment-plan links: the shape of a plan, its validation and the schedule
 * builder. Safe to import on the client (the dashboard form) and the server.
 */
import { z } from 'zod'

export const PLAN_FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'HALF_YEARLY'] as const
export type PlanFrequency = (typeof PLAN_FREQUENCIES)[number]

export const FREQUENCY_LABELS: Record<PlanFrequency, { one: string; many: string; months: number }> = {
  MONTHLY: { one: 'Monthly installment', many: 'monthly installments', months: 1 },
  QUARTERLY: { one: 'Quarterly installment', many: 'quarterly installments', months: 3 },
  HALF_YEARLY: { one: 'Half-yearly installment', many: 'half-yearly installments', months: 6 },
}

/** Largest price we accept: 100 billion. Keeps every sum a safe JS integer. */
export const MAX_PRICE = 100_000_000_000

export const InstallmentRowSchema = z.object({
  label: z.string().trim().min(1).max(80),
  /** When it is due, in words: "On booking", "Months 1 to 36", "On possession". */
  due: z.string().trim().max(80).optional().default(''),
  /** Amount of one payment, whole currency units. */
  amount: z.number().int().min(0).max(MAX_PRICE),
  /** How many payments of `amount`. */
  count: z.number().int().min(1).max(240),
})
export type InstallmentRow = z.infer<typeof InstallmentRowSchema>

export const PaymentPlanInputSchema = z
  .object({
    title: z.string().trim().min(2).max(120),
    unitDetails: z.string().trim().max(500).optional().default(''),
    projectId: z.string().uuid().nullable().optional(),
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('PKR'),
    totalPrice: z.number().int().min(1).max(MAX_PRICE),
    installments: z.array(InstallmentRowSchema).min(1).max(20),
    note: z.string().trim().max(1000).optional().default(''),
    /** ISO date (yyyy-mm-dd) after which the offer shows as expired. */
    validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    const sum = scheduleTotal(v.installments)
    if (sum !== v.totalPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['installments'],
        message: `The schedule adds up to ${formatMoney(sum, v.currency)}, not ${formatMoney(v.totalPrice, v.currency)}.`,
      })
    }
  })
export type PaymentPlanInput = z.input<typeof PaymentPlanInputSchema>
export type PaymentPlanData = z.output<typeof PaymentPlanInputSchema>

export function scheduleTotal(rows: ReadonlyArray<Pick<InstallmentRow, 'amount' | 'count'>>): number {
  return rows.reduce((sum, r) => sum + r.amount * r.count, 0)
}

export type ScheduleBuilderInput = {
  totalPrice: number
  /** Percent paid on booking, 0 to 100. */
  downPaymentPct: number
  /** Percent paid on possession, 0 to 100. */
  possessionPct: number
  installments: number
  frequency: PlanFrequency
}

/**
 * The usual Pakistani plan: down payment, equal installments, a final payment
 * on possession. Amounts are whole units; rounding leftovers go to the down
 * payment so the rows always add up to the price exactly.
 */
export function buildSchedule(input: ScheduleBuilderInput): InstallmentRow[] {
  const total = Math.max(0, Math.round(input.totalPrice))
  const pct = (p: number) => Math.min(100, Math.max(0, p))
  let down = Math.round((total * pct(input.downPaymentPct)) / 100)
  const possession = Math.min(total - down, Math.round((total * pct(input.possessionPct)) / 100))
  const rest = total - down - possession
  const n = Math.max(0, Math.floor(input.installments))
  const each = n > 0 ? Math.floor(rest / n) : 0
  down += n > 0 ? rest - each * n : rest

  const f = FREQUENCY_LABELS[input.frequency]
  const rows: InstallmentRow[] = []
  if (down > 0) rows.push({ label: 'Down payment', due: 'On booking', amount: down, count: 1 })
  if (n > 0 && each > 0) {
    const span = n * f.months
    rows.push({
      label: n === 1 ? f.one : `${n} ${f.many}`,
      due: n === 1 ? `After ${f.months} month${f.months === 1 ? '' : 's'}` : `Over ${span} months`,
      amount: each,
      count: n,
    })
  }
  if (possession > 0) rows.push({ label: 'On possession', due: 'At handover', amount: possession, count: 1 })
  return rows
}

/** "PKR 25,000,000". */
export function formatMoney(amount: number, currency = 'PKR'): string {
  return `${currency} ${Math.round(amount).toLocaleString('en-US')}`
}

/** "2.5 crore", "45 lakh": how prices are said in Pakistan. Null below one lakh or for other currencies. */
export function pkrInWords(amount: number, currency = 'PKR'): string | null {
  if (currency !== 'PKR') return null
  const trim = (n: number) => Number(n.toFixed(2)).toString()
  if (amount >= 10_000_000) return `${trim(amount / 10_000_000)} crore`
  if (amount >= 100_000) return `${trim(amount / 100_000)} lakh`
  return null
}

/** Opening the link does not count while a crawler builds a preview (WhatsApp, Facebook, Slack...). */
const BOT_UA = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|slack|discord|skype|linkedin|embedly|headless|lighthouse|curl|wget|python|go-http|node-fetch|axios/i

export function isLikelyBot(userAgent: string | null | undefined): boolean {
  return !userAgent || BOT_UA.test(userAgent)
}
