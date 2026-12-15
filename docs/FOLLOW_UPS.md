# Lead follow-ups, visit reminders and the daily summary

Leads that the AI agent (or the widget) captures get automatic follow-ups, so no
enquiry goes cold because the sales team was busy. Everything runs from the
existing `/api/cron/communications` job and goes through the communications
outbox, so retries, idempotency and the delivery log work the same as for other
notifications.

## Turn it on

Settings → your website → **Follow-ups** (owners only):

| Setting | Default | What it does |
|---|---|---|
| Follow up new leads | off | Sends up to 5 messages to each new lead |
| Days after capture | 1, 3, 7 | When each message goes out |
| Visit messages on WhatsApp | on | Visit reminders and after-visit messages also go on WhatsApp |
| Daily leads summary | on | 9:00 email to the website's notification emails |

## Lead follow-ups

A lead is enrolled when it is captured (`ensureLeadForRoom`) and the setting is on.
Each run (`runLeadNurture`) claims due leads with `FOR UPDATE SKIP LOCKED` and a
15-minute lease, so parallel cron runs never send twice. Before each message it checks:

1. **Stops** when the lead has moved past Qualified, booked a visit, replied after the
   last follow-up, has no usable phone or email, or the sequence is too old.
2. **Waits** while the visitor wrote in the last 12 hours or an agent replied in the
   last 24 hours (a live conversation is better than an automatic nudge).
3. **Waits** until 10:00–20:00 in the website's time zone.

Channel: WhatsApp when the number is valid, WhatsApp is connected and the
`lead_follow_up` template is approved; otherwise email. Each send is written to the
lead's activity log. Messages are at least 12 hours apart. Agents can stop a lead's
follow-ups from the lead page.

## Visit reminders

`runVisitMessages` sends for each confirmed booking:

- a reminder 24 hours before (skipped when it was booked less than 20 hours before),
- a reminder 1 hour before (skipped when booked less than 2 hours before),
- an after-visit message 2–48 hours after the end, in office hours. It also asks
  people who could not come to pick a new time, so it doubles as the no-show nudge.

Each one is claimed on the booking row in the same transaction as the enqueue, so it
is sent once. A booking cancelled after queueing is not sent (render returns null).

## Daily summary

From 09:00 local time, one email per notification address per day with new leads
(hot first), today's visits, leads going cold (no update for 3 days) and what the AI
agent did. Days with nothing to report are skipped.

Lead heat (`src/lib/lead-heat.ts`): phone +2, email +1, project +2, budget +1,
property type +1, timeline within 3 months +2, booking +3. Hot is 6 or more, warm 3 or more.

## WhatsApp templates to create in Meta

WhatsApp only allows free text inside the 24-hour window, so these need approved
templates. Create them in WhatsApp Manager (or from the Templates page), language
`en`, body only. The Follow-ups settings show their status.

| Name | Category | Body |
|---|---|---|
| `lead_follow_up` | Marketing | Hi {{1}}, thanks for your interest in {{2}}. Would you like the latest prices and payment plan, or a site visit? Reply here and {{3}} will help you. |
| `visit_reminder` | Utility | Hi {{1}}, a reminder of your visit with {{2}} on {{3}}. Reply here if you need to change the time. |
| `visit_follow_up` | Utility | Hi {{1}}, thank you for visiting {{2}}. Any questions about units or the payment plan? Reply here. If you could not make it, reply and we will find a new time. |

Parameters: `lead_follow_up` = first name, project, company; `visit_reminder` =
name, company, date and time; `visit_follow_up` = name, company.

Marketing templates need the person's opt-in to WhatsApp messages from you. Without
approved templates everything still works by email.
