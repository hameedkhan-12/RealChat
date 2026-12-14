# CRM webhooks

RealChat can push leads, pipeline changes, bookings and handoffs to any system
that accepts an HTTPS POST: your own CRM, HubSpot or Salesforce through
Zapier or Make, or a custom API.

Set it up in **Settings → your domain → CRM integration** (owners only): add
the endpoint URL, pick the events, and store the signing secret that is shown
once. **Send test** posts a signed `ping` right away.

## Events

| Event | When | `data` |
| --- | --- | --- |
| `lead.created` | A visitor first leaves a phone number or email in the chat | `{ lead }` |
| `lead.status_changed` | Someone moves a lead to another stage | `{ lead, change: { from, to, note } }` |
| `booking.created` | A visitor books a visit | `{ booking, conversationId, leadId }` |
| `handoff.requested` | A visitor taps "Talk to a person" | `{ conversation, contact, leadId }` |
| `ping` | **Send test** | `{ message }` |

Every request body is an envelope:

```jsonc
{
  "id": "9d4c…",                 // event id, same for every endpoint
  "type": "lead.created",
  "apiVersion": "2026-12-14",
  "createdAt": "2026-12-14T10:15:00.000Z",
  "domain": { "id": "…", "name": "Lakeview Realty" },
  "data": {
    "lead": {
      "id": "…", "status": "NEW", "createdAt": "…",
      "contact": { "id": "…", "name": "Ayesha", "email": null, "phone": "+923001234567" },
      "project": { "id": "…", "name": "DHA Phase 6" },
      "assignedTo": null,
      "qualification": { "propertyType": "House", "budget": "2-3 crore", "purpose": "Live in", "timeline": "3 months", "contactPreference": "WhatsApp", "status": "QUALIFIED" },
      "answers": [{ "key": "budget", "question": "Your budget?", "answer": "2-3 crore" }],
      "source": { "channel": "WIDGET", "pageUrl": "https://…", "landingPath": "/dha-phase-6", "referrer": "facebook.com", "utm": { "utm_source": "facebook" }, "gclid": null, "fbclid": "…" },
      "conversationUrl": "https://app.example.com/conversations/…"
    }
  }
}
```

The payload is a snapshot taken when the event happened; a retry sends the
same bytes. Use `data.lead.id` as the key to upsert in your CRM.

## Headers

| Header | Value |
| --- | --- |
| `X-RealChat-Event` | event type |
| `X-RealChat-Event-Id` | envelope `id` (deduplicate on this) |
| `X-RealChat-Delivery` | this attempt's delivery id |
| `X-RealChat-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256>` |

## Verifying the signature

The signature is HMAC-SHA256, keyed with your `whsec_…` secret, over
`<t>.<raw body>`. Reject requests older than five minutes.

```js
import crypto from 'node:crypto'

export function verify(secret, header, rawBody, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')))
  const t = Number(parts.t)
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest()
  const given = Buffer.from(parts.v1 ?? '', 'hex')
  return given.length === expected.length && crypto.timingSafeEqual(given, expected)
}
```

Use the raw request body, before any JSON parsing.

## Delivery

- Answer with any 2xx within 10 seconds. Redirects are not followed.
- Other answers and timeouts are retried after 1 min, 5 min, 30 min, 2 h, 6 h,
  12 h and 24 h (8 attempts, about two days). Failed deliveries can be retried
  from Settings.
- `410 Gone` switches the endpoint off at once; 60 failed attempts in a row
  also switch it off. **Resume** in Settings turns it back on.
- Deliveries are sent by `/api/cron/communications`, so that cron must run
  (every minute is a good interval).
- Only public HTTPS hosts are allowed. For local testing against
  `http://localhost`, set `WEBHOOKS_ALLOW_PRIVATE_URLS=true` (never in
  production).
