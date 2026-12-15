import { describe, it, expect, vi, beforeEach } from 'vitest'

const jar = new Map<string, string>()
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }),
}))

import { pickWebsite } from '@/lib/current-website'
import { WEBSITE_COOKIE } from '@/lib/website-cookie'

const sites = [
  { id: 'a', name: 'alpha.pk' },
  { id: 'b', name: 'beta.com' },
]

describe('pickWebsite', () => {
  beforeEach(() => jar.clear())

  it('returns null when the account has no website', async () => {
    expect(await pickWebsite([], 'a')).toBeNull()
  })

  it('defaults to the first website', async () => {
    expect((await pickWebsite(sites))?.id).toBe('a')
  })

  it('uses the switcher cookie, then lets ?domain= override it', async () => {
    jar.set(WEBSITE_COOKIE, 'b')
    expect((await pickWebsite(sites))?.id).toBe('b')
    expect((await pickWebsite(sites, 'a'))?.id).toBe('a')
  })

  it('ignores ids that are not one of the user’s websites', async () => {
    jar.set(WEBSITE_COOKIE, 'someone-else')
    expect((await pickWebsite(sites, 'also-not-mine'))?.id).toBe('a')
    expect((await pickWebsite(sites, ['a', 'b']))?.id).toBe('a')
  })
})
