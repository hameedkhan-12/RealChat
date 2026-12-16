# Plans, limits and self-serve signup

A new agency signs up, names its company and website on `/onboarding`, and
starts a 14-day free trial. Every workspace has a plan; the plan decides how
many websites, team members, AI replies and WhatsApp numbers it can have, and
which paid features are on. Payments are manual for now: an owner asks for a
plan on `/billing`, a platform admin takes the payment (bank transfer,
JazzCash, Easypaisa) and switches the plan on `/admin`. A payment gateway
added later only has to make the same change.

## Plans

The catalogue lives in code, in `src/lib/plans.ts` (`PLANS`). Edit prices,
limits and features there; the Billing page, the checks and the admin page all
read it. The prices shipped are examples.

| Plan | Price / month | Websites | Team members | AI replies / month | WhatsApp numbers | Follow-ups | CRM webhooks |
|---|---|---|---|---|---|---|---|
| Free trial (14 days) | free | 3 | 10 | 1,000 | 3 | yes | yes |
| Starter | Rs 9,999 | 1 | 3 | 500 | 1 | no | no |
| Growth | Rs 24,999 | 3 | 10 | 3,000 | 3 | yes | yes |
| Agency | Rs 59,999 | 10 | 30 | 10,000 | 10 | yes | yes |

All plans include the AI sales agent. Team members count everyone in the
workspace plus invitations that are still open. AI replies count replies and
handoffs (not test-chat previews or failures) since the 1st of the month, UTC,
across all of the workspace's websites. Each website's own monthly limit in
Settings → AI sales agent still applies on top.

## Status

`Workspace.plan` and `Workspace.subscriptionStatus` are stored; the effective
plan is worked out by `resolvePlan()`:

- **TRIALING** until `trialEndsAt`. A trial without an end date never runs out
  (admins can use this for pilots).
- **ACTIVE**, with `currentPeriodEnd` as a reminder of the paid-until date.
  Nothing switches off automatically on that date; the admin decides.
- **PAST_DUE** keeps the plan and shows a banner.
- **CANCELED**, or a trial that has ended, is **paused**: the inbox, leads and
  human chat keep working; the AI agent stops answering, follow-ups and visit
  WhatsApp messages stop, and nothing new can be added (websites, invites,
  numbers). Booking emails and the daily summary keep going.

Workspaces that existed before this change were moved to Growth / Active by
the migration, so nothing changes for them.

## Where limits are checked

| What | Where |
|---|---|
| Websites | `createWebsite()` (`src/server/websites.ts`), used by onboarding and Add website |
| Team members | `onInviteAgent` and `POST /api/agent/invite/create` |
| WhatsApp numbers | `saveWhatsAppNumber()`, for a new or re-activated number (manual and Embedded Signup) |
| AI replies | `runSalesAgent()`, before calling the model; returns `limit_reached` and the chat falls back as before |
| AI agent, follow-ups, CRM webhooks | turning them on in settings; follow-up and visit jobs re-check before sending |

Limits are checked inside the same transaction as the insert, after a
per-workspace advisory lock, so two people adding at the same time cannot both
take the last free slot. A refusal is HTTP 402 with code `PLAN_LIMIT` or
`PLAN_FEATURE`; the UI shows "Upgrade under Billing".

## Pages

- `/onboarding`: company name, website and time zone. Creates the workspace
  (on a trial) and the first website with default hours and chat questions.
  New sign-ups land here; the dashboard sends anyone without a website here.
- Dashboard: a setup checklist for owners (widget, projects, FAQs, team, AI
  agent, WhatsApp) until the required steps are done.
- `/billing` (Setup → Plan and billing): plan, status, usage bars and the plan
  cards. Owners can request a plan; one open request per workspace.
- A banner on every page when the trial has 7 days or less, has ended, or
  payment is overdue.
- `/admin`: platform admins only. Open requests first, then every workspace
  with its usage. Set plan, status and the trial-end / paid-until date. Saving
  closes the open request.

## Setup

Set `PLATFORM_ADMIN_EMAILS` to a comma-separated list of the emails you sign in
with. They see `/admin` (everyone else gets a 404) and get an email for each
upgrade request (SMTP must be configured).

## Adding a payment gateway later

When a payment succeeds, set `plan`, `subscriptionStatus = 'ACTIVE'` and
`currentPeriodEnd` on the workspace, and mark open `PlanRequest`s done, which
is what `onAdminSetPlan` does today. A failed renewal sets `PAST_DUE`, and
`CANCELED` pauses the workspace.
