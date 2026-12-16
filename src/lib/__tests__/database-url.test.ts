import { describe, expect, it } from 'vitest'
import { directDatabaseUrl, tuneDatabaseUrl } from '@/lib/database-url'

describe('tuneDatabaseUrl', () => {
  it('adds a wake-up timeout and PgBouncer mode for a pooled Neon URL', () => {
    const url = new URL(tuneDatabaseUrl('postgresql://u:p@ep-cool-1-pooler.ap-southeast-1.aws.neon.tech/db?sslmode=require')!)
    expect(url.searchParams.get('connect_timeout')).toBe('15')
    expect(url.searchParams.get('pgbouncer')).toBe('true')
    expect(url.searchParams.get('sslmode')).toBe('require')
    expect(url.password).toBe('p')
  })

  it('leaves the direct host without pgbouncer and keeps explicit values', () => {
    const direct = new URL(tuneDatabaseUrl('postgresql://u:p@ep-cool-1.aws.neon.tech/db?connect_timeout=30')!)
    expect(direct.searchParams.get('connect_timeout')).toBe('30')
    expect(direct.searchParams.has('pgbouncer')).toBe(false)
    const pooled = new URL(tuneDatabaseUrl('postgres://u@ep-x-pooler.neon.tech/db?pgbouncer=false')!)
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
