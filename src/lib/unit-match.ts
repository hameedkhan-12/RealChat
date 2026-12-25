import { parseAmount } from './units'
import { formatMoney, pkrInWords } from './payment-plans'

/**
 * Pure rules for "does this free unit fit this waiting buyer?". Buyers say
 * budgets the way the chat asked them ("1 to 3 crore", "Under 1 crore",
 * "Above 3 crore", "2-3 cr", "90 lakh") and types loosely ("2 bed flat").
 */

export type BudgetRange = { min: number | null; max: number | null }

const AMOUNT = String.raw`(\d+(?:[.,]\d+)?\s*(?:[a-z]+)?)`

/** Splits "1 to 3 crore" into "1 crore" and "3 crore": the unit of the second applies to a bare first. */
function pair(a: string, b: string): [number | null, number | null] {
  const unit = b.match(/[a-z]+\s*$/)?.[0] ?? ''
  const first = /[a-z]/.test(a) ? a : `${a} ${unit}`
  return [parseAmount(first.trim()), parseAmount(b.trim())]
}

export function parseBudgetRange(raw: string | null | undefined): BudgetRange | null {
  if (!raw) return null
  const text = raw
    .toLowerCase()
    .replace(/(pkr|rs\.?|rupees?)/g, ' ')
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
  let m = text.match(new RegExp(String.raw`^(?:between\s+)?${AMOUNT}\s*(?:to|-|–|and|se)\s*${AMOUNT}$`))
  if (m) {
    const [lo, hi] = pair(m[1], m[2])
    if (lo && hi) return { min: Math.min(lo, hi), max: Math.max(lo, hi) }
  }
  m = text.match(new RegExp(String.raw`^(?:under|below|less than|up ?to|upto|max(?:imum)?|within|tak)\s+${AMOUNT}$`))
  if (m) {
    const v = parseAmount(m[1].trim())
    if (v) return { min: null, max: v }
  }
  m = text.match(new RegExp(String.raw`^(?:above|over|more than|min(?:imum)?|from|at least)\s+${AMOUNT}$`)) ?? text.match(new RegExp(String.raw`^${AMOUNT}\s*(?:\+|plus|or more|and above)$`))
  if (m) {
    const v = parseAmount(m[1].trim())
    if (v) return { min: v, max: null }
  }
  const single = parseAmount(text)
  // "2 crore" means about 2 crore.
  return single ? { min: Math.round(single * 0.7), max: single } : null
}

/** A little room either side: buyers stretch, and "under 1 crore" still looks at 1.05 crore. */
export function priceFits(price: number, range: BudgetRange): boolean {
  if (range.max != null && price > range.max * 1.1) return false
  if (range.min != null && price < range.min * 0.85) return false
  return true
}

const KINDS: Array<[RegExp, string]> = [
  [/\b(penthouse)s?\b/, 'penthouse'],
  [/\b(studio)s?\b/, 'studio'],
  [/\b(apartment|flat|appartment)s?\b/, 'apartment'],
  [/\b(villa)s?\b/, 'villa'],
  [/\b(house|home|bungalow)s?\b/, 'house'],
  [/\b(plot|land|marla|kanal)s?\b/, 'plot'],
  [/\b(shop|retail)s?\b/, 'shop'],
  [/\b(office)s?\b/, 'office'],
]

/** The kind of property a buyer asked for, if their words name one. */
export function wantedKind(text: string | null | undefined): string | null {
  const t = text?.toLowerCase() ?? ''
  return KINDS.find(([re]) => re.test(t))?.[1] ?? null
}

export function unitKind(kind: string): string | null {
  return wantedKind(kind)
}

/** "2 bed", "3 bedroom", "2bhk". */
export function wantedBedrooms(text: string | null | undefined): number | null {
  const m = text?.toLowerCase().match(/(\d)\s*-?\s*(?:bed|bedroom|bhk|br)s?\b/)
  return m ? Number(m[1]) : null
}

export type MatchBuyer = {
  projectId: string | null
  budget: string | null
  propertyType: string | null
}
export type MatchUnit = { projectId: string; kind: string; bedrooms: number | null; price: number }

/**
 * Null when the unit doesn't fit; otherwise a score (higher = better fit).
 * A buyer needs a project or a budget we can read, so a buyer we know nothing
 * about is never messaged about every new unit.
 */
export function matchScore(unit: MatchUnit, buyer: MatchBuyer): number | null {
  if (buyer.projectId && buyer.projectId !== unit.projectId) return null
  const range = parseBudgetRange(buyer.budget)
  if (!buyer.projectId && !range) return null
  if (range && !priceFits(unit.price, range)) return null
  const want = wantedKind(buyer.propertyType)
  const have = unitKind(unit.kind)
  if (want && have && want !== have) return null
  const beds = wantedBedrooms(buyer.propertyType)
  if (beds != null && unit.bedrooms != null && beds !== unit.bedrooms) return null
  let score = 0
  if (buyer.projectId) score += 3
  if (range) score += 3
  if (want && want === have) score += 1
  if (beds != null && beds === unit.bedrooms) score += 1
  return score
}

/** "PKR 22,500,000 (2.25 crore)". */
export function priceLabel(amount: number, currency: string | null): string {
  const words = pkrInWords(amount, currency || 'PKR')
  return words ? `${formatMoney(amount, currency || 'PKR')} (${words})` : formatMoney(amount, currency || 'PKR')
}
