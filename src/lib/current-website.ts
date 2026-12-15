import { cookies } from 'next/headers'
import { WEBSITE_COOKIE } from './website-cookie'

export { WEBSITE_COOKIE }

/**
 * The website the dashboard is showing. One choice, made in the sidebar's
 * website switcher, scopes every page: an explicit `?domain=` (old links,
 * notification emails) wins, then the switcher's cookie, then the first website.
 * Only ids from `websites` (the user's own memberships) are ever returned.
 */
export async function pickWebsite<T extends { id: string }>(websites: T[], requested?: string | string[]): Promise<T | null> {
  if (websites.length === 0) return null
  const byId = (id: string | undefined) => (id ? websites.find((w) => w.id === id) : undefined)
  const fromQuery = typeof requested === 'string' ? byId(requested) : undefined
  if (fromQuery) return fromQuery
  const jar = await cookies()
  return byId(jar.get(WEBSITE_COOKIE)?.value) ?? websites[0]
}
