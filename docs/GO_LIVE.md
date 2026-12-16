# Go-live runbook

This runbook takes RealChat from "works on my machine" to running for real
customers on Vercel and Neon. Follow it in order. Budget about two hours the
first time, and most of that is creating accounts.

`docs/DEPLOYMENT.md` covers everyday deploys and migrations once you are live.

## 0. Decide the address

Pick the public address of the app, for example `chat.yourcompany.com`. It
shows up in three places:

- the widget embed code,
- the links in emails,
- the Clerk production instance, which needs a domain you control.

Use a subdomain you can add DNS records to.

## 1. Database (Neon)

1. **Region.** Create the project in the region closest to your customers. For
   Pakistan that is **AWS Asia Pacific (Singapore), `aws-ap-southeast-1`**.
2. **Copy two connection strings** from Neon → Connect:
   - **Pooled.** The host contains `-pooler`. This becomes `DATABASE_URL`, which
     the app uses.
   - **Direct.** The same string without `-pooler`. This becomes `DIRECT_URL`,
     used for migrations and the worker.

   Both strings must end in `?sslmode=require`.
3. **What the app adds automatically.** You do not need to add these yourself:
   - `connect_timeout=15`, so the first request after Neon has gone to sleep
     waits for it to wake up instead of failing with "Can't reach database
     server";
   - `pgbouncer=true` on the pooled URL.
4. **Apply the migrations** from your machine:

   ```bash
   DIRECT_URL="postgresql://…direct…" npm run db:deploy
   ```

5. **Plan choice.** On Neon's free plan the database sleeps when idle, and the
   first visitor after a quiet spell waits 1 to 3 seconds. For a live sales
   chat, consider a paid plan with scale-to-zero turned off.

## 2. Vercel project

1. Import the GitHub repo. Leave the framework as detected; the build command
   is `npm run build`.
2. **Region: match the database.** `vercel.json` currently pins `"regions":
   ["iad1"]` (US East). If the database is in Singapore, change it to
   `["sin1"]`. Every page makes several database queries, so a region mismatch
   adds about 0.2 s to each query.

   | Neon region | Vercel region |
   |---|---|
   | `aws-ap-southeast-1` (Singapore) | `sin1` |
   | `aws-eu-central-1` (Frankfurt) | `fra1` |
   | `aws-us-east-1` (N. Virginia) | `iad1` |

3. Add your domain under Settings → Domains.

## 3. Accounts to create

| Service | What for | Free tier fine at the start? |
|---|---|---|
| Clerk (production instance) | Sign-in | Yes |
| Pusher Channels | Live inbox updates | Yes |
| Upstash Redis | Rate limits, alert throttling | Yes |
| Cloudflare Turnstile | Bot protection on the widget | Yes |
| SMTP (Brevo, Zoho Mail, Google Workspace…) | Lead, handoff and reminder emails | Brevo's free plan sends 300 emails a day |
| Anthropic API | AI sales agent | Pay as you go |

For Clerk, create a **production** instance: its keys start with `pk_live_`
and `sk_live_`. Then add the DNS records Clerk shows you. Development keys
work, but they show a banner and have low limits.

## 4. Environment variables (Vercel → Settings → Environment Variables)

Generate the secrets once:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # WIDGET_SESSION_TOKEN_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"      # CRON_SECRET
```

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_APP_URL` | `https://chat.yourcompany.com` |
| `DATABASE_URL` | Neon **pooled** URL |
| `DIRECT_URL` | Neon **direct** URL |
| `CLERK_SECRET_KEY`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk production keys |
| `PUSHER_APP_ID`, `PUSHER_KEY`, `PUSHER_SECRET`, `PUSHER_CLUSTER`, `NEXT_PUBLIC_PUSHER_KEY`, `NEXT_PUBLIC_PUSHER_CLUSTER` | Pusher app (cluster `ap2` is Mumbai) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Upstash database (pick the Singapore region) |
| `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Turnstile widget for your domain |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Your mail provider |
| `CRON_SECRET` | The generated hex string |
| `WIDGET_SESSION_TOKEN_KEY` | The generated base64 key. Never change it casually. |
| `ANTHROPIC_API_KEY` | From the Anthropic Console |
| `PLATFORM_ADMIN_EMAILS` | Your email. It opens `/admin` and gets plan requests and error alerts. |
| `ALERT_EMAILS` (optional) | Who gets error emails, if not the admins. `off` turns them off. |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (optional) | Only when you connect WhatsApp (see `docs/WHATSAPP_ONBOARDING.md`) |

Keep `WHATSAPP_INBOUND_MODE` unset, which means `inline`, unless you also run
the worker (section 6).

## 5. Preflight from your machine

Before the first real visitor, pull the production variables and run the
preflight:

```bash
npx vercel env pull .env.production.local
set -a; . ./.env.production.local; set +a
npm run preflight
```

The preflight checks:

- that every required variable is set,
- that you are not using Clerk test keys,
- the database URLs, and the connection and migrations,
- that it can sign in to SMTP,
- that it can reach Redis,
- that the Anthropic key works (a free call that uses no tokens).

Fix every ✗ and read every !. The preflight never prints your secrets. Delete
`.env.production.local` when you are done.

## 6. Schedules

Two endpoints must be called on a schedule, each with the header
`Authorization: Bearer $CRON_SECRET`:

| Endpoint | How often | What it does |
|---|---|---|
| `/api/cron/communications` | **every minute** | Sends queued emails and WhatsApp messages and retries failed ones, plus follow-ups, visit reminders, the daily summary and CRM webhooks |
| `/api/cron/housekeeping` | daily | Follow-up reminders and cleanup |

**Housekeeping** is already in `vercel.json` (02:00 Pakistan time). That works
on the free Hobby plan.

**Communications every minute:** on Vercel Hobby, cron jobs can run at most
once a day, and a deploy fails if `vercel.json` asks for more. So either:

- **Free option:** use an external scheduler such as cron-job.org or Upstash
  QStash. Point it at `https://chat.yourcompany.com/api/cron/communications`,
  every minute, using GET, with the header `Authorization: Bearer <CRON_SECRET>`.
- **Vercel Pro:** add this to `crons` in `vercel.json` (Vercel sends the
  header itself):

  ```json
  { "path": "/api/cron/communications", "schedule": "* * * * *" }
  ```

**Lead alerts don't wait for the schedule.** New lead alerts and handoff emails
are sent straight after the request that created them. The schedule picks up
retries, timed messages, and anything that was missed.

**The worker is optional.** It is only needed for
`WHATSAPP_INBOUND_MODE=queue`, to absorb large WhatsApp bursts. If you use it,
run `npm run worker` on a host that keeps processes running (Railway, Render,
Fly.io) with the same variables, plus `DIRECT_URL`.

## 7. Monitoring

- **Uptime.** Add a free monitor (UptimeRobot, Better Stack) on
  `https://chat.yourcompany.com/api/health/ready`. It returns 503 when the
  database is unreachable.
- **System status.** `/admin` shows the checks at the top: database, latest
  migration, when each schedule last ran, stuck notifications, and which
  integrations are set up. For a monitor that can send headers, the same
  details are at `/api/health/ready` with `Authorization: Bearer
  $CRON_SECRET`.
- **Error emails.** In production, any logged error emails `ALERT_EMAILS` (or
  the platform admins).
  - The same error is sent at most once every 30 minutes, and at most 12
    emails an hour in total.
  - Personal data in the details is already redacted.

## 8. Smoke test (15 minutes)

1. Sign up with a fresh email. You should land on onboarding, then on the
   dashboard with the setup checklist.
2. Under Install widget, copy the code into a test page on your site. Open the
   widget, answer the questions and leave contact details. The lead appears
   under Leads, and the lead email arrives within seconds.
3. Ask for a human in the widget. The handoff appears in the inbox as live,
   and the email arrives.
4. Book a visit. A confirmation email arrives, and the booking is under
   Appointments.
5. Turn on the AI agent (Settings → AI sales agent), try the test chat, then
   ask the live widget a question about a project.
6. Open `/admin`. Every check should be green within two minutes of the
   schedule starting.

## 9. Your company's website

- Add the widget code just before `</body>` on every page, or through the
  site's tag manager.
- In Website settings → General, add both `https://yourcompany.com` and
  `https://www.yourcompany.com` as allowed origins. Onboarding fills these in
  for you.
- Set office hours (Availability) and the team's notification emails before
  you announce the widget.

## Rollback

- **App:** in Vercel → Deployments, promote the previous deployment. It takes
  one click and the change is instant.
- **Database:** migrations are additive, so the previous app version works
  against the new schema. See `docs/DEPLOYMENT.md`.
