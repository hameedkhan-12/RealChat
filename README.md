# RealChat - Real Estate Chat Widget

Embeddable AI chatbot widget for real estate websites. Built with Next.js 16, TypeScript, Prisma + PostgreSQL, Clerk auth, Pusher, and Tailwind/shadcn/ui.

## Features

- **Multi-tenant architecture**: Each tenant = one domain with isolated data
- **Embeddable chat widget**: JavaScript embed script (`/embed.js`) for any website
- **Rule-based conversation flow**: Server-side state machine with branching logic (no AI/LLM)
- **Human handoff**: Bot → Waiting Agent → Live → Closed status machine
- **Appointment booking**: Timezone-aware slot generation with transactional booking
- **Lead management**: Capture visitor leads with email/phone/name
- **Brand customization**: Logo, colors, welcome message, position
- **Dashboard**: Conversations, appointments, leads, settings

## Tech Stack

- **Framework**: Next.js 16 (App Router, Turbopack)
- **Language**: TypeScript (strict mode)
- **Database**: PostgreSQL with Prisma ORM
- **Auth**: Clerk
- **Realtime**: Pusher
- **Styling**: Tailwind CSS + shadcn/ui
- **Testing**: Vitest
- **Email**: Nodemailer (SMTP)

## Quick Start

### Prerequisites

- Node.js 18+
- PostgreSQL database
- Clerk account
- Pusher account (optional, for realtime features)
- Uploadcare account (optional, for image uploads)

### Installation

```bash
# Clone the repository
git clone https://github.com/your-org/realchat.git
cd realchat

# Install dependencies
npm install

# Set up environment variables
cp .env.example .env
# Edit .env with your values

# Set up the database
npx prisma migrate dev
npx prisma generate

# Start development server
npm run dev
```

### Try it with sample data

Sign up once at http://localhost:3000, then fill your local database with a
sample real-estate website so every page has something to show:

```bash
npm run demo
```

It adds a website called `demo-realty.test` to your account (your own websites
are not touched) with 4 projects and their units, 10 answers, a chat flow,
about 44 website and WhatsApp conversations over the last 30 days, leads in
every pipeline stage, follow-ups (one overdue), site visits (today, tomorrow
and one waiting for an outcome), unit holds and sales, and a payment plan.
Pick it in the website switcher at the top of the sidebar.

- `npm run demo -- --reset` deletes the sample website and builds it again with fresh dates.
- `npm run demo -- --email you@example.com` picks the user when several have signed up (default: the newest).
- It only runs on a database on this machine. It never runs with `NODE_ENV=production`;
  for a throwaway remote test database add `--force`.
- Replies in the sample WhatsApp chats won't send unless a WhatsApp number is connected.

### Environment Variables

See `.env.example` for all required variables:

| Variable | Description | Required |
|----------|-------------|----------|
| `DATABASE_URL` | PostgreSQL connection string | Yes |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk publishable key | Yes |
| `CLERK_SECRET_KEY` | Clerk secret key | Yes |
| `PUSHER_APP_ID` | Pusher app ID | No |
| `PUSHER_KEY` | Pusher key | No |
| `PUSHER_SECRET` | Pusher secret | No |
| `PUSHER_CLUSTER` | Pusher cluster | No |
| `NEXT_PUBLIC_PUSHER_KEY` | Pusher public key | No |
| `NEXT_PUBLIC_PUSHER_CLUSTER` | Pusher public cluster | No |
| `UPSTASH_REDIS_REST_URL` | Upstash Redis URL | No |
| `UPSTASH_REDIS_REST_TOKEN` | Upstash REST token | No |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret | No |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare Turnstile site key | No |
| `NEXT_PUBLIC_UPLOAD_CARE_PUBLIC_KEY` | Uploadcare public key | No |
| `WIDGET_SESSION_TOKEN_KEY` | 32-byte key for encrypted session-token recovery | Production |
| `SMTP_HOST` | SMTP host | No |
| `SMTP_PORT` | SMTP port | No |
| `SMTP_USER` | SMTP user | No |
| `SMTP_PASS` | SMTP password | No |
| `SMTP_FROM` | SMTP from address | No |

### Deploy

#### Vercel + Neon (Recommended)

1. Push code to GitHub
2. Connect Vercel to your GitHub repo
3. Add environment variables in Vercel dashboard
4. Create a Neon Postgres database
5. Add `DATABASE_URL` to Vercel environment variables
6. Deploy

### Running Tests

```bash
# Run all tests
npm run test

# Run typecheck
npx tsc --noEmit --skipLibCheck

# Run lint
npm run lint

# Run build
npm run build
```

## Architecture

### Conversation Flow

1. Visitor opens chat widget
2. Widget requests session via `/api/widget/session`
3. Bot asks configured questions one at a time
4. Answers are saved to `CustomerResponses`
5. On completion, visitor can book appointment, talk to person, or finish
6. Lead and all answers are saved; tenant is notified via email

### Security

- Tenant-scoped data access (all queries filtered by `domainId`)
- JWT session tokens with SHA-256 hashing
- Rate limiting per IP
- Cloudflare Turnstile bot protection
- Secure embedding with origin validation
- Content Security Policy headers

## Project Structure

```
src/
  actions/          Server actions
  app/              Next.js App Router pages
  components/       React components
  components/ui/    shadcn/ui components
  context/          React context providers
  hooks/            Custom React hooks
  lib/              Utility libraries
  schemas/          Zod validation schemas
  server/           Server-side logic
  providers/        Theme/auth providers
prisma/
  schema.prisma     Database schema
  migrations/       Prisma migration history
public/
  embed.js          Chatbot embed script
docs/
  BACKUP_AND_RECOVERY.md   PostgreSQL backup strategy and recovery procedure
  DEPLOYMENT.md            Deployment, migration, and rollback procedures
```

## Documentation

- [Backup and Recovery](docs/BACKUP_AND_RECOVERY.md) — PostgreSQL backup strategy, recovery procedure, RPO/RTO targets
- [Deployment](docs/DEPLOYMENT.md) — Deployment procedure, migration process, rollback strategy
- [Phase reports](docs/reports/) — Hardening and feature reports (P0.x, P1.x, R0 to R5.2)
- [Tenant isolation](docs/TENANT_ISOLATION.md) — Application-level scoping and the staged Postgres RLS rollout
- [Background jobs](docs/BACKGROUND_JOBS.md) — Postgres job queue, worker process and the WhatsApp inbound path
- [Connecting WhatsApp numbers](docs/WHATSAPP_ONBOARDING.md) — Several numbers per domain and Embedded Signup v4
- [CRM webhooks](docs/WEBHOOKS.md) — Send leads, stage changes, bookings and handoffs to an outside CRM
- [AI sales agent](docs/AI_AGENT.md) — Answers, qualifies, books visits and hands off on the website and WhatsApp
- [Go-live runbook](docs/GO_LIVE.md) — Neon, Vercel, environment, schedules, monitoring and a smoke test for the first launch
- [Plans and signup](docs/PLANS.md) — Free trial, plans and limits, Billing and the admin page for manual payments
- [Security](SECURITY.md) — Authentication, authorization, tenant isolation, rate limiting, vulnerability reporting


## License

MIT

## Release Checklist

- [ ] `npm ci` succeeds
- [ ] `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` pass
- [ ] `npx prisma validate` succeeds
- [ ] Production env vars set (PUSHER, UPSTASH, TURNSTILE, SMTP, CRON_SECRET)
- [ ] `.env` not committed; `.env.example` up to date
- [ ] Tenant `allowedOrigins` configured for each embed domain
- [ ] Turnstile secret + site key configured (or widget accepts visitors without bot check in non-production)
- [ ] SMTP configured (Resend SMTP recommended) and `SMTP_FROM` domain verified
- [ ] CRON_SECRET set and `/api/cron/housekeeping` and `/api/cron/communications` wired to cron triggers
- [ ] WhatsApp app secret + verify token configured as a pair (only when using WhatsApp)
