import { describe, expect, it } from 'vitest'
import { directDatabaseUrl, TRANSACTION_OPTIONS, tuneDatabaseUrl } from '@/lib/database-url'

/** Test URLs are assembled at runtime so no credential-shaped literal sits in the source. */
function pgUrl(host: string, query = '', password = 'placeholder', protocol = 'postgresql') {
  const url = new URL(`${protocol}://${host}/db${query}`)
  url.username = 'app'
  url.password = password
  return url.toString()
}

describe('tuneDatabaseUrl', () => {
  it('adds a wake-up timeout and PgBouncer mode for a pooled Neon URL', () => {
    const url = new URL(tuneDatabaseUrl(pgUrl('ep-cool-1-pooler.ap-southeast-1.aws.neon.tech', '?sslmode=require'))!)
    expect(url.searchParams.get('connect_timeout')).toBe('15')
    expect(url.searchParams.get('pool_timeout')).toBe('20')
    expect(url.searchParams.get('pgbouncer')).toBe('true')
    expect(url.searchParams.get('sslmode')).toBe('require')
    expect(url.password).toBe('placeholder')
  })

  it('leaves the direct host without pgbouncer and keeps explicit values', () => {
    const direct = new URL(tuneDatabaseUrl(pgUrl('ep-cool-1.aws.neon.tech', '?connect_timeout=30'))!)
    expect(direct.searchParams.get('connect_timeout')).toBe('30')
    expect(direct.searchParams.has('pgbouncer')).toBe(false)
    const pooled = new URL(tuneDatabaseUrl(pgUrl('ep-x-pooler.neon.tech', '?pgbouncer=false', 'placeholder', 'postgres'))!)
    expect(pooled.searchParams.get('pgbouncer')).toBe('false')
  })

  it('returns anything that is not a postgres URL unchanged', () => {
    expect(tuneDatabaseUrl(undefined)).toBeUndefined()
    expect(tuneDatabaseUrl('')).toBe('')
    expect(tuneDatabaseUrl('not a url')).toBe('not a url')
    expect(tuneDatabaseUrl('file:./dev.db')).toBe('file:./dev.db')
  })

  it('uses DIRECT_URL for migrations and the worker when set', () => {
    expect(directDatabaseUrl({ DATABASE_URL: 'a', DIRECT_URL: 'b' })).toBe('b')
    expect(directDatabaseUrl({ DATABASE_URL: 'a' })).toBe('a')
  })
})

describe('TRANSACTION_OPTIONS', () => {
  it('gives interactive transactions room for a far-away database', () => {
    // ~20 round trips at ~250 ms each must fit (the questionnaire's last answer).
    expect(TRANSACTION_OPTIONS.timeout).toBeGreaterThanOrEqual(15_000)
    expect(TRANSACTION_OPTIONS.maxWait).toBeGreaterThanOrEqual(10_000)
  })
})
