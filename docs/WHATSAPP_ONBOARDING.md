# Connecting WhatsApp numbers

A domain can connect several WhatsApp Business numbers, from one or more
WhatsApp Business Accounts (WABAs). Each number gets its own WHATSAPP
`Channel`. A conversation belongs to the number the customer wrote to, and
replies always leave from that number, because Meta's 24-hour service window
is per business number. The **default** number sends notifications.

## Self-serve: Embedded Signup v4

Requires a Meta app with Tech Provider access and a *Facebook Login for
Business* configuration for WhatsApp Embedded Signup.

| Env var | Value |
| --- | --- |
| `NEXT_PUBLIC_META_APP_ID` | The Meta app id |
| `NEXT_PUBLIC_WHATSAPP_ES_CONFIG_ID` | The Login for Business configuration id |
| `WHATSAPP_APP_SECRET` | The same app's secret (already used for webhook signatures) |

Flow (`src/server/communications/whatsapp/embedded-signup.ts`):

1. The owner clicks **Connect a WhatsApp number** in Settings. The browser
   runs Meta's popup and receives a code (valid 30 seconds) and the chosen
   WABA and phone number ids.
2. The server exchanges the code for a business token.
3. It checks that the phone number is listed under that WABA. The ids come
   from the browser and are never trusted on their own.
4. It subscribes the app to the WABA's webhooks (`POST /{waba}/subscribed_apps`).
5. It registers the number for Cloud API with a random 6-digit two-step PIN,
   stored encrypted. If the number already has a PIN, registration fails, the
   number is saved inactive with the error, and the owner enters the existing
   PIN in Settings to register it.
6. It stores the number (token encrypted), creates its channel and syncs the
   WABA's templates.

Subscribe the app to the `messages`, `message_template_status_update`,
`template_category_update`, `message_template_quality_update` and
`account_update` webhook fields.

## Manual

Owners can still paste a phone number id, WABA id and system-user token in
Settings. This adds (or updates) that number.
