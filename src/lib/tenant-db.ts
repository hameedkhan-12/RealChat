import 'server-only'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Runs `fn` in a transaction scoped to the given domains for Postgres RLS.
 * The `app.domain_ids` setting is transaction-local (`set_config(..., true)`),
 * so it can never leak to another request through a pooled connection.
 *
 * Enforcement applies only when the connection's role is not the table owner
 * (see migration 20261213100000_tenant_rls_policies). Under the owner role this
 * is a plain transaction, so callers can adopt it before the role switch.
 */
export async function withTenant<T>(
  domainIds: readonly string[],
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { timeout?: number; maxWait?: number }
): Promise<T> {
  if (domainIds.length === 0) throw new Error('withTenant requires at least one domain id')
  for (const id of domainIds) {
    if (!UUID_RE.test(id)) throw new Error('withTenant received an invalid domain id')
  }
  const literal = `{${domainIds.join(',')}}`
  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.domain_ids', ${literal}, true)`
    return fn(tx)
  }, options)
}
