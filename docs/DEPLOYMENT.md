# Deployment

This document describes the RealChat production deployment process, database migration procedure, and rollback strategy. For the first production launch, follow [GO_LIVE.md](GO_LIVE.md).

## Architecture

RealChat is a Next.js 16 modular monolith deployed to Vercel, with a PostgreSQL database on Neon.

- Application: Vercel (serverless functions + Edge middleware)
- Database: Neon PostgreSQL
- Auth: Clerk
- Realtime: Pusher
- Rate limiting: Upstash Redis
- Bot protection: Cloudflare Turnstile
- Email: SMTP (Nodemailer)

## Environment Variables

Never commit `.env` files. Required production variables (see `.env.example` for the full list):

- `DATABASE_URL` — PostgreSQL connection string (pooled, with `sslmode=require`). The app adds `connect_timeout=15` and, on a `-pooler` host, `pgbouncer=true`.
- `DIRECT_URL` — direct (non-pooled) connection string, used by `npm run db:deploy` and the worker
- `CLERK_SECRET_KEY` / `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` — Clerk auth
- `PUSHER_APP_ID`, `PUSHER_KEY`, `PUSHER_SECRET`, `PUSHER_CLUSTER` — Pusher realtime
- `NEXT_PUBLIC_PUSHER_KEY`, `NEXT_PUBLIC_PUSHER_CLUSTER` — Pusher client keys
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` — Rate limiting
- `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` — Cloudflare Turnstile
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — Email
- `CRON_SECRET` — Cron endpoint protection
- `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` — LLM provider
- `NEXT_PUBLIC_APP_URL` — Application base URL
- `WIDGET_SESSION_TOKEN_KEY` — 32-byte AES-256-GCM key (base64 or 64-char hex) for encrypted session-token recovery. **Required in production.**
- `COMMUNICATION_SECRET_KEY` — optional 32-byte key for encrypting stored WhatsApp access tokens (derived from `WIDGET_SESSION_TOKEN_KEY` when omitted)
- `WHATSAPP_APP_SECRET` + `WHATSAPP_VERIFY_TOKEN` — required as a pair to enable the official Cloud API webhook. `WHATSAPP_GRAPH_VERSION` defaults to `v25.0`.

Server-only secrets must never be exposed through `NEXT_PUBLIC_` variables.

### Widget session token key

`WIDGET_SESSION_TOKEN_KEY` encrypts the recoverable copy of each widget session
token used to answer idempotent retries. Authentication still uses only the
SHA-256 `sessionTokenHash`; plaintext tokens are never persisted.

Generate a key once per environment and store it as a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Server startup (`src/instrumentation.ts`) calls the validated environment
loader, so a production deployment rejects a missing or malformed key before
serving traffic. `GET /api/health` also exercises the same validation.

**Rotation:** replace the key on every instance at the same time; there is no
dual-key mode. Existing sessions remain valid because authentication uses the
stored hash. A retry that needs the encrypted copy after rotation cannot decrypt
it and rotates that one room to a new token under a row lock; the client
receiving that response gets a valid token, while the previous token for that
room is invalidated. Clients that merely restore via
`GET /api/widget/messages` are unaffected. Retries are scoped to a single
`(domainId, idempotencyKey)`, so rotation does not invalidate unrelated
conversations. Plan the cutover for low traffic, or accept a one-time token
re-issue for any client retrying a lost session-creation response across it.

## Deployment Procedure

1. **Review code changes** in a pull request; require approval before merging to `main`.
2. **Run automated checks** — the CI pipeline (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests, integration tests, and the production build on every push and PR.
3. **Merge to `main`** — Vercel automatically deploys on push to `main`.
4. **Review pending database migrations** — if the PR includes `prisma/schema.prisma` changes, a new migration must be created and reviewed.
5. **Apply migrations** — run `npx prisma migrate deploy` against the production database as a controlled step (not automatically on every deploy).
6. **Verify health checks** — confirm `GET /api/health` returns `{status: "ok"}`.
7. **Verify widget and dashboard** — test widget embedding, owner dashboard, agent dashboard, and human takeover.
8. **Monitor application errors** — watch the error alert emails, the system status at the top of `/admin`, and 5xx rates after deploy.

## Database Migration Procedure

Migrations are managed with Prisma Migrate. Migration files live in `prisma/migrations/`.

### Creating a New Migration

1. Edit `prisma/schema.prisma` to reflect the desired schema change.
2. Generate the migration SQL: `npx prisma migrate dev --name <description>` (against a local/dev database).
3. Review the generated SQL in `prisma/migrations/<timestamp>_<description>/migration.sql`.
4. Ensure the change is backward-compatible (additive preferred; avoid destructive changes).
5. Commit the migration file with the schema change.

### Applying Migrations to Production

Migrations are applied as a controlled step, separate from application deployment:

```bash
npm run db:deploy   # prisma migrate deploy over DIRECT_URL
```

PgBouncer (Neon's `-pooler` host) cannot hold the lock `prisma migrate deploy` takes, so the script uses `DIRECT_URL`. This runs all pending migrations against the production database. It is non-destructive for additive changes.

### Rollback Compatibility

Prisma Migrate does not support automatic "down" migrations. To roll back a schema change:

1. Create a new migration that reverses the change (e.g., drop an added column or table).
2. Apply it via `npx prisma migrate deploy`.

Do not assume rolling back application code rolls back database migrations. Application code should support both old and new schema states during a transition.

## Rollback Strategy

### Application Rollback

If a deployment introduces a regression:

1. Revert the application commit on `main` (or deploy the previous known-good image).
2. Vercel redeploys automatically on push to `main`.

### Database Rollback

Database schema changes are NOT automatically rolled back with application code. If a migration causes issues:

1. Create a reversing migration.
2. Apply it via `npx prisma migrate deploy`.
3. Verify application functionality.

### Data Rollback

If data corruption is suspected, follow the restoration procedure in `docs/BACKUP_AND_RECOVERY.md`.

## Health Checks

- `GET /api/health` returns `{status: "ok", timestamp, env, service}`: liveness only, no database.
- `GET /api/health/ready` checks the database and returns 503 when it is unreachable. Point uptime monitors here. With `Authorization: Bearer $CRON_SECRET` it also lists every check: latest migration, when each schedule last ran, stuck notifications, configured integrations. The same checks are at the top of `/admin`.
- `npm run preflight` runs the configuration, database, SMTP, Redis and AI-key checks from a machine with the production environment loaded.

## Communications (P1.4)

- Apply `prisma/migrations/20261206180000_add_communications` and `20261207100000_add_communication_delivery_states` before deploying the new code.
- Wire **both** cron endpoints with `Authorization: Bearer $CRON_SECRET`:
  - `/api/cron/housekeeping` (existing booking cleanup; also enqueues due follow-up reminders)
  - `/api/cron/communications` (claims and sends pending notifications, applies bounded retries)
  A schedule of every minute is suitable for the communications worker; `FOR UPDATE SKIP LOCKED`
  makes concurrent executions safe.
- Configure the Meta Cloud API webhook URL as `https://<app>/api/webhooks/whatsapp` with the value
  of `WHATSAPP_VERIFY_TOKEN`. Meta sends `GET` for verification and signed `POST` events; requests
  without a valid `X-Hub-Signature-256` are rejected.
- Per-domain credentials are entered by the OWNER in Domain Settings. Each domain needs its own
  phone number ID and access token with permissions for the approved templates listed in
  `src/lib/communications.ts` (`lead_alert`, `lead_assigned`, `follow_up_reminder`,
  `visitor_confirmation`). Meta business verification and template approval are external steps.
- Provider acceptance (`SENT`) is not proof of delivery; final states arrive through webhooks.

## Responsibilities

- Application deployment: Vercel (automatic on push to `main`)
- Migration application: Engineering team (controlled step)
- Production incident response: Engineering team
