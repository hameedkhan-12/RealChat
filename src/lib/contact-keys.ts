/**
 * Match keys for spotting the same buyer twice. The database computes the same
 * keys into Customer.phoneKey / emailKey with a trigger (realchat_phone_key /
 * realchat_email_key in the duplicate_buyers migration); keep the two in step.
 */

/** Digits with country code. Pakistani 03xx… / 3xx… become 923xx…. */
export function phoneKey(raw: string | null | undefined): string | null {
  if (!raw) return null
  let digits = raw.replace(/\D/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.length === 11 && digits.startsWith('03')) digits = `92${digits.slice(1)}`
  else if (digits.length === 10 && digits.startsWith('3')) digits = `92${digits}`
  return digits.length >= 8 && digits.length <= 15 ? digits : null
}

export function emailKey(raw: string | null | undefined): string | null {
  const email = raw?.trim().toLowerCase()
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
}
