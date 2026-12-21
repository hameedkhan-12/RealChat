/**
 * Connection settings that make Prisma behave on serverless Postgres (Neon):
 *
 * - `connect_timeout=15`: Neon suspends idle databases and takes a few
 *   seconds to wake. Prisma's default of 5 s turns that wake-up into
 *   "Can't reach database server" on the first request after a quiet spell.
 * - `pool_timeout=20`: likewise for "Timed out fetching a new connection from
 *   the connection pool" (default 10 s) while it wakes.
 * - `pgbouncer=true` on a pooled URL (host contains `-pooler`): Prisma then
 *   avoids named prepared statements, which PgBouncer's transaction mode
 *   cannot keep across connections.
 *
 * Parameters already present in the URL are left alone, so an explicit value
 * always wins. Non-URL strings are returned unchanged.
 */
export function tuneDatabaseUrl(raw: string | undefined): string | undefined {
  if (!raw) return raw
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return raw
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) return raw
  const params = url.searchParams
  if (!params.has('connect_timeout')) params.set('connect_timeout', '15')
  // Waiting for a free pooled connection while the database wakes up.
  if (!params.has('pool_timeout')) params.set('pool_timeout', '20')
  if (url.hostname.includes('-pooler.') && !params.has('pgbouncer')) params.set('pgbouncer', 'true')
  return url.toString()
}

/** The URL for migrations and the worker: DIRECT_URL when set, else DATABASE_URL. */
export function directDatabaseUrl(env: { DIRECT_URL?: string; DATABASE_URL: string }): string {
  return env.DIRECT_URL || env.DATABASE_URL
}

/**
 * Interactive transactions get 15 s instead of Prisma's 5 s. Every query in a
 * transaction is one network round trip; against a hosted database far from
 * the server (Neon in the US from a laptop in Pakistan is ~250 ms each), the
 * ~20 queries that finish a chat questionnaire took longer than 5 s and the
 * visitor saw "Failed to send message". Row locks keep this safe.
 */
export const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const
