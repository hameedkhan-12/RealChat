import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Prisma } from '@prisma/client'
import { client } from '@/lib/prisma'
import { withTenant } from '@/lib/tenant-db'
import { uid, seedDomain, seedCustomer, seedRoom, cleanup } from './seed'

// A non-owner role, as the production runtime role will be. The table owner
// (this test's connection) bypasses RLS because policies are not FORCED.
const PROBE = 'realchat_rls_probe'

beforeAll(async () => {
  await client.$executeRawUnsafe(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${PROBE}') THEN CREATE ROLE ${PROBE} NOLOGIN; END IF;
  END $$`)
  await client.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${PROBE}`)
  await client.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${PROBE}`)
})

afterEach(cleanup)

async function asProbe(tx: Prisma.TransactionClient) {
  await tx.$executeRawUnsafe(`SET LOCAL ROLE ${PROBE}`)
}

async function twoTenants() {
  const a = await seedDomain({ name: 'Tenant A' })
  const b = await seedDomain({ name: 'Tenant B' })
  const ca = await seedCustomer({ domainId: a.id, name: 'Alice' })
  const cb = await seedCustomer({ domainId: b.id, name: 'Bob' })
  const ra = await seedRoom({ id: uid(), domainId: a.id, customerId: ca.id, status: 'BOT' })
  const rb = await seedRoom({ id: uid(), domainId: b.id, customerId: cb.id, status: 'BOT' })
  await client.chatMessage.createMany({
    data: [
      { chatRoomId: ra.id, message: 'from A' },
      { chatRoomId: rb.id, message: 'from B' },
    ],
  })
  return { a, b, ra, rb }
}

describe('tenant row-level security', () => {
  it('leaves the owner role unaffected, so the rollout changes nothing at deploy', async () => {
    const { a, b } = await twoTenants()
    const seen = await withTenant([a.id], (tx) =>
      tx.customer.findMany({ where: { domainId: { in: [a.id, b.id] } } })
    )
    expect(seen).toHaveLength(2)
  })

  it('shows a non-owner role only the rows of its domains, including child tables', async () => {
    const { a, b, ra, rb } = await twoTenants()
    const result = await withTenant([a.id], async (tx) => {
      await asProbe(tx)
      return {
        customers: await tx.customer.findMany({ where: { domainId: { in: [a.id, b.id] } } }),
        domains: await tx.domain.findMany({ where: { id: { in: [a.id, b.id] } } }),
        messages: await tx.chatMessage.findMany({ where: { chatRoomId: { in: [ra.id, rb.id] } } }),
        channels: await tx.channel.findMany({ where: { domainId: { in: [a.id, b.id] } } }),
      }
    })
    expect(result.customers.map((c) => c.name)).toEqual(['Alice'])
    expect(result.domains.map((d) => d.id)).toEqual([a.id])
    expect(result.messages.map((m) => m.message)).toEqual(['from A'])
    expect(result.channels.every((c) => c.domainId === a.id)).toBe(true)
  })

  it('fails closed when no tenant is set', async () => {
    const { a } = await twoTenants()
    const rows = await client.$transaction(async (tx) => {
      await asProbe(tx)
      return tx.customer.findMany({ where: { domainId: a.id } })
    })
    expect(rows).toHaveLength(0)
  })

  it('rejects writes into another tenant', async () => {
    const { a, b } = await twoTenants()
    await expect(
      withTenant([a.id], async (tx) => {
        await asProbe(tx)
        await tx.customer.create({ data: { domainId: b.id, name: 'Mallory' } })
      })
    ).rejects.toThrow(/row-level security/)
  })

  it('keeps the tenant setting local to its transaction', async () => {
    const { a } = await twoTenants()
    await withTenant([a.id], async () => undefined)
    const [row] = await client.$queryRaw<Array<{ v: string | null }>>`SELECT current_setting('app.domain_ids', true) AS v`
    expect(row.v ?? '').toBe('')
  })

  it('covers every table that carries a domainId', async () => {
    // A new tenant table without a policy would be readable across tenants
    // once the app runs as the restricted role. Fail the build instead.
    const unprotected = await client.$queryRaw<{ table: string }[]>`
      SELECT c.relname AS table
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM information_schema.columns col
                    WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'domainId')
        AND (NOT c.relrowsecurity
             OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation'))`
    expect(unprotected.map((r) => r.table)).toEqual([])
  })

  it('refuses malformed domain ids before touching the database', async () => {
    await expect(withTenant(["x'); DROP TABLE \"Domain\"; --"], async () => 1)).rejects.toThrow(/invalid domain id/)
    await expect(withTenant([], async () => 1)).rejects.toThrow(/at least one/)
  })
})
