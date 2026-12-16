import 'server-only'
import { getEnv } from '@/env'
import { requireUserWithEmail } from '@/lib/auth'
import { AuthError } from '@/lib/errors'

export function isPlatformAdminEmail(email: string | null | undefined): boolean {
  return Boolean(email) && getEnv().PLATFORM_ADMIN_EMAILS.includes(email!.trim().toLowerCase())
}

/** The signed-in user, when their verified Clerk email is listed in PLATFORM_ADMIN_EMAILS. */
export async function requirePlatformAdmin() {
  const { user, email } = await requireUserWithEmail()
  if (!isPlatformAdminEmail(email)) throw new AuthError('FORBIDDEN')
  return user
}

export async function isPlatformAdmin(): Promise<boolean> {
  try {
    await requirePlatformAdmin()
    return true
  } catch {
    return false
  }
}
