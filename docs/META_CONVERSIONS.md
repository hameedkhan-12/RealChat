# Ad results and Meta ads feedback

Two parts, both for website owners only.

## 1. Which ads bring buyers (Analytics page)

Analytics now opens with a table of every ad campaign since it started:

| Campaign | Leads | Visits booked | Visits done | Sales | Spent | Per lead | Per visit | Per sale |
|---|---|---|---|---|---|---|---|---|

- A lead belongs to the **last** campaign it came from before it became a lead (`utm_campaign` on the landing page link).
- "Spent" is typed in by the owner, in whole rupees, once per campaign (click **Add** in the row). Clearing it to 0 removes it. A campaign you entered spend for shows even before it has leads.
- Per lead, per visit and per sale are spend divided by the count. A campaign with cheap leads but no visits is the one to cut.

For leads to carry a campaign, every ad link needs UTM tags. In Meta Ads Manager, under **Tracking → URL parameters**:

```
utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{ad.name}}
```

Meta adds `fbclid` to the link by itself; RealChat keeps it with the chat.

## 2. Meta ads feedback (Settings → Integrations)

Sends these to Meta's Conversions API so Facebook and Instagram can optimise ads for people who actually visit and buy:

| RealChat event | Meta event | action_source |
|---|---|---|
| Lead captured | `Lead` | chat |
| Site visit booked | `Schedule` | chat |
| Site visit done (marked Visited on Appointments) | `SiteVisit` (custom) | physical_store |
| Sale (lead converted) | `Purchase` with value in PKR = sold unit prices; `Sale` (custom) when no unit with a price is linked | physical_store |

Only website chats are sent (WhatsApp leads did not come through your website pixel). Each event goes once, and its `event_id` is the lead id plus the event name, so a lead that moves back and forth between stages still counts once for Meta.

### What is sent

Only SHA-256 hashes of the phone number (as `92…`), email and RealChat's customer id, plus `fbc` built from the ad click id. Names, messages and answers are never sent. An event with no phone, no email and no ad click is skipped (Meta could not match it).

Mention this in your website's privacy policy, for example: "We share hashed contact details with Meta to measure our advertising."

### Setup

1. Meta **Events Manager** → choose your dataset (pixel) → copy its **ID** (digits only).
2. Same dataset → **Settings → Conversions API → Generate access token**. Copy it.
3. RealChat → **Settings → Integrations → Meta ads feedback** → paste both → **Connect**. The token is stored encrypted and is never shown again.
4. To check: Events Manager → **Test events** → copy the test code, paste it in RealChat, **Save**, then **Send test event**. It shows in Test events within a minute.
5. Clear the test code and **Save** to go live. While a test code is set, every event goes to Test events only.

### Timing and limits

- Events are sent by the communications cron (`/api/cron/communications`), so it must run (every minute in production, see GO_LIVE.md). Most arrive within a few minutes.
- Meta refuses events older than 7 days, so anything older than 6.5 days is not sent. Turning this on does not back-fill older history.
- If Meta refuses a batch (for example an expired token), the card shows the error, the events stay queued and RealChat retries every 10 minutes until they are too old. Paste a new token to fix it. Other errors are retried up to 5 times.
- **Disconnect** deletes the token and stops anything still queued.
