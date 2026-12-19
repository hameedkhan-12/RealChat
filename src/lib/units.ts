import { z } from 'zod'
import { MAX_PRICE } from '@/lib/payment-plans'

/**
 * Unit inventory: shared rules for the units page, the CSV import and the AI
 * assistant's unit search. Safe on the client and the server.
 */

export const UNIT_STATUSES = ['AVAILABLE', 'ON_HOLD', 'SOLD'] as const
export type UnitStatus = (typeof UNIT_STATUSES)[number]

export const UNIT_STATUS_LABELS: Record<UnitStatus, string> = {
  AVAILABLE: 'Available',
  ON_HOLD: 'On hold',
  SOLD: 'Sold',
}

/** Suggestions for the kind field; any short text is accepted. */
export const UNIT_KINDS = ['Apartment', 'Penthouse', 'House', 'Villa', 'Plot', 'Shop', 'Office', 'Studio'] as const

export const MAX_HOLD_DAYS = 30

const UNITS: Array<[RegExp, number]> = [
  [/^(arab|arba|arb|billion|bn)$/, 1_000_000_000],
  [/^(crore|crores|cr|karor|karore|caror)$/, 10_000_000],
  [/^(million|mn|m)$/, 1_000_000],
  [/^(lakh|lakhs|lac|lacs|l)$/, 100_000],
  [/^(thousand|hazar|hazaar|k)$/, 1_000],
]

/**
 * A price as people write it in Pakistan: "2.5 crore", "45 lac", "1.2cr",
 * "25,000,000", "PKR 3.5 million", "Rs. 90 lakh". Null when it is not a price.
 */
export function parseAmount(input: string | number | null | undefined): number | null {
  if (input == null) return null
  if (typeof input === 'number') return Number.isFinite(input) && input > 0 ? Math.round(input) : null
  const text = input
    .toLowerCase()
    .replace(/(pkr|rs\.?|rupees?|aed|usd|\$)/g, ' ')
    .replace(/,/g, '')
    .trim()
  const m = text.match(/^(\d+(?:\.\d+)?)\s*([a-z]+)?$/)
  if (!m) return null
  const value = Number(m[1])
  if (!Number.isFinite(value) || value <= 0) return null
  if (!m[2]) return Math.round(value)
  const unit = UNITS.find(([re]) => re.test(m[2]!))
  return unit ? Math.round(value * unit[1]) : null
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()

export const UnitInputSchema = z.object({
  code: z.string().trim().min(1).max(40),
  kind: z.string().trim().min(1).max(40).default('Apartment'),
  bedrooms: z.coerce.number().int().min(0).max(20).nullable().optional(),
  size: text(60),
  floor: text(30),
  block: text(60),
  price: z.union([z.number(), z.string()]).transform((v, ctx) => {
    const amount = parseAmount(v)
    if (!amount || amount > MAX_PRICE) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a price like 25000000, 2.5 crore or 90 lakh' })
      return z.NEVER
    }
    return amount
  }),
  status: z.enum(UNIT_STATUSES).default('AVAILABLE'),
  features: text(500),
  floorPlanUrl: z
    .string()
    .trim()
    .max(500)
    .url()
    .refine((u) => /^https:\/\//i.test(u), 'Use an https:// link')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
})
export type UnitInput = z.input<typeof UnitInputSchema>
export type UnitData = z.output<typeof UnitInputSchema>

/** A hold that has run out counts as available again. */
export function isAvailable(unit: { status: string; heldUntil: Date | string | null }, now = new Date()): boolean {
  if (unit.status === 'AVAILABLE') return true
  return unit.status === 'ON_HOLD' && unit.heldUntil != null && new Date(unit.heldUntil).getTime() <= now.getTime()
}

/** "7th" → "7th floor", "Ground" → "Ground floor", "7" → "floor 7", "Floor 7" unchanged. */
export function floorText(floor: string): string {
  if (/floor/i.test(floor)) return floor
  if (/^(\d+(st|nd|rd|th)|ground|lower ground|upper ground|basement|mezzanine)$/i.test(floor.trim())) return `${floor} floor`
  return `floor ${floor}`
}

/** What a buyer sees as the unit's name: "2-bed Apartment B-704, Tower B, 7th floor". */
export function unitTitle(u: { code: string; kind: string; bedrooms: number | null; block: string | null; floor: string | null }): string {
  const bed = u.bedrooms ? `${u.bedrooms}-bed ` : ''
  const where = [u.block, u.floor && floorText(u.floor)].filter(Boolean).join(', ')
  return `${bed}${u.kind} ${u.code}${where ? `, ${where}` : ''}`
}
