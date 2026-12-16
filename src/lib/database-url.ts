/**
 * Connection settings that make Prisma behave on serverless Postgres (Neon):
 *
 * - `connect_timeout=15`: Neon suspends idle databases and takes a few
 *   seconds to wake. Prisma's default of 5 s turns that wake-up into
 *   "Can't reach database server" on the first request after a quiet spell.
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
  if (url.hostname.includes('-pooler.') && !params.has('pgbouncer')) params.set('pgbouncer', 'true')
  return url.toString()
}

/** The URL for migrations and the worker: DIRECT_URL when set, else DATABASE_URL. */
export function directDatabaseUrl(env: { DIRECT_URL?: string; DATABASE_URL: string }): string {
  return env.DIRECT_URL || env.DATABASE_URL
}
