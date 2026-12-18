/**
 * Bringing old leads back: shared rules for the import, the template
 * variables and the replies. Safe on the client and the server.
 */

/**
 * A phone number as WhatsApp wants it (country code, digits only). Local
 * Pakistani numbers (0300 1234567, 300 1234567) get +92; anything with a
 * country code is kept. Null when it cannot be a mobile number.
 */
export function toWaId(phone: string | null | undefined, countryCode = '92'): string | null {
  if (!phone) return null
  let d = phone.replace(/[^\d+]/g, '')
  if (d.startsWith('+')) d = d.slice(1)
  else if (d.startsWith('00')) d = d.slice(2)
  else if (countryCode === '92' && /^03\d{9}$/.test(d)) d = `92${d.slice(1)}`
  else if (countryCode === '92' && /^3\d{9}$/.test(d)) d = `92${d}`
  d = d.replace(/\D/g, '')
  return d.length >= 10 && d.length <= 15 ? d : null
}

/** Where a template variable's value comes from. `text:` is a fixed value. */
export const VARIABLE_SOURCES = {
  first_name: 'Buyer first name',
  full_name: 'Buyer full name',
  company: 'Your company name',
  project: 'Project they asked about',
} as const
export type VariableSource = keyof typeof VARIABLE_SOURCES | `text:${string}`

export type VariableContext = {
  customerName: string | null
  companyName: string
  projectName: string | null
}

/**
 * The name a buyer knows the business by: the workspace name the owner chose
 * at signup, unless it is still the automatic "<owner> workspace", then the
 * website's name.
 */
export function companyName(workspaceName: string | null | undefined, domainName: string): string {
  const w = workspaceName?.trim()
  return w && !/ workspace$/i.test(w) ? w : domainName
}

/** Never empty: Meta rejects a template send with a blank parameter. */
export function resolveVariable(source: string, ctx: VariableContext): string {
  const first = ctx.customerName?.trim().split(/\s+/)[0]
  switch (source) {
    case 'first_name':
      return first || 'there'
    case 'full_name':
      return ctx.customerName?.trim() || 'there'
    case 'company':
      return ctx.companyName
    case 'project':
      return ctx.projectName?.trim() || 'a property'
    default:
      return source.startsWith('text:') && source.slice(5).trim() ? source.slice(5).trim() : '-'
  }
}

/** A sensible default for a variable by its name or position. */
export function defaultSource(variable: string): VariableSource {
  const v = variable.toLowerCase()
  if (v === '1' || v.includes('first') || v === 'name' || v.includes('customer')) return 'first_name'
  if (v === '2' || v.includes('company') || v.includes('business')) return 'company'
  return 'project'
}

/**
 * "Stop" in the ways people say it in Pakistan: English, Urdu and Roman Urdu.
 * Matched against the whole (short) reply, so "don't stop sending" is not an opt-out.
 */
const STOP_RE =
  /^(stop|unsubscribe|opt ?out|remove me|don'?t (message|contact) me|no more messages?|band karo|band kar do|mat bhejo|message na karo|na bhejein|nahi chahiye|نہیں چاہیے|بند کرو|بند کریں|مت بھیجو)[.! ]*$/i

export function isStopReply(text: string | null | undefined): boolean {
  if (!text) return false
  return STOP_RE.test(text.trim())
}

export const TARGET_STATUS_LABELS: Record<string, string> = {
  QUEUED: 'Waiting to send',
  SENT: 'Sent, no reply yet',
  REPLIED: 'Replied',
  INTERESTED: 'Still looking',
  NOT_INTERESTED: 'Not interested',
  OPTED_OUT: 'Asked to stop',
  SKIPPED: 'Skipped',
  FAILED: 'Could not send',
}

export const SKIP_REASON_LABELS: Record<string, string> = {
  OPTED_OUT: 'Asked not to be contacted',
  NO_PHONE: 'No valid WhatsApp number',
  CONVERTED: 'Already a customer',
  ACTIVE_CHAT: 'Talked to you in the last 30 days',
  RECENTLY_CONTACTED: 'Re-contacted in the last 30 days',
}
