# Tenant isolation

RealChat isolates tenants twice:

1. **Application layer** (today): every query filters by `domainId`, behind
   `requireDomainAccess` / `requireResourceAccess`, covered by the
   tenant-isolation and authorization test suites.
2. **Postgres row-level security** (staged): policies from migration
   `20261213100000_tenant_rls_policies` make a missed filter return no rows
   instead of another tenant's rows.

## How the policies work

- `app_domain_ids()` reads the transaction-local setting `app.domain_ids`
  (a Postgres `uuid[]` literal). Absent or empty means **no rows** (fail closed).
- Every table with a `domainId` allows a row only when its `domainId` is in
  that set. `ChatMessage` and `CustomerResponses` follow their room;
  `Workspace` and `WorkspaceMember` follow the workspaces of those domains.
  `User` is global and has no policy.
- `withTenant(domainIds, fn)` in `src/lib/tenant-db.ts` opens a transaction,
  sets `app.domain_ids` with `set_config(..., true)` (local to the
  transaction, so it never leaks through a pooled connection), then runs `fn`.

Policies are **enabled, not forced**: the table owner bypasses them. The role
in today's `DATABASE_URL` owns the tables, so deploying the migration changes
no behaviour.

## Rollout

1. Merge this change. Nothing changes at runtime.
2. Move request-scoped reads and writes onto `withTenant(...)`, starting with
   the dashboard actions that already call `requireDomainAccess`.
3. Create the runtime and service roles (once per database):

   ```sql
   CREATE ROLE realchat_app LOGIN PASSWORD '...';          -- subject to RLS
   CREATE ROLE realchat_service LOGIN PASSWORD '...' BYPASSRLS; -- cron, webhooks, workers
   GRANT USAGE ON SCHEMA public TO realchat_app, realchat_service;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO realchat_app, realchat_service;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public
     GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO realchat_app, realchat_service;
   ```

4. Point the web tier's `DATABASE_URL` at `realchat_app`, and cron, webhooks
   and workers at `realchat_service`. Migrations keep using the owner role.
5. Optionally `ALTER TABLE ... FORCE ROW LEVEL SECURITY` once nothing relies on
   owner access at runtime.

`src/__integration__/pg/tenant-rls.pg.test.ts` proves the policies with a
non-owner probe role: cross-tenant reads return nothing, cross-tenant writes
are rejected, an unset tenant sees nothing, and the setting does not outlive
its transaction.
