# Overseas buyers

Tools for selling to Pakistanis who live abroad (UAE, Saudi Arabia, UK, USA and others). They can't walk into the office, they book on their own clock, and fraud is their first worry. This adds three things.

## 1. Video calls on the buyer's clock

**Turn it on:** Availability → Booking rules → **Offer video calls**. Optionally paste a fixed meeting link (Google Meet, Zoom). Leave it empty and the team calls the buyer on WhatsApp video.

- Video calls use the same open hours as site visits. A video call and a site visit can't overlap, because one team takes both.
- In the chat widget and on payment-plan pages, the buyer picks **Visit in person** or **Video call**.
- When the buyer's browser is in another time zone, every time is shown on their clock with the office time beside it, for example "9:30 am, 10:30 am Pakistan time". Days are their days too.
- The confirmation email, the calendar invite and the 24 h and 1 h reminders give the time as "Sat 26 Dec, 9:30 am your time (10:30 am Pakistan time)", plus the meeting link. The calendar invite puts the link in its location.
- The WhatsApp `visit_reminder` template has one slot for the time. For a video call the slot reads "…, by video call (link)". You don't need a new template.
- Appointments: video calls carry a **Video call** badge and a **Join** button, and the buyer's own clock appears under the time.
- The AI agent's `find_visit_slots` says whether video calls are offered, and `book_visit` takes `mode: video`.

Booking a video call while video calls are turned off returns `VIDEO_VISITS_OFF`. Webhook `booking.*` payloads now include `mode` (`SITE` or `VIDEO`) and `meetingUrl`.

## 2. Buyers abroad in your leads

A buyer counts as abroad when their phone number has the calling code of a country where many Pakistanis live. The list is in `src/lib/overseas.ts`. Pakistani numbers, local landlines and unknown codes never count.

- Leads → **Abroad** filter (`?abroad=1`), which combines with search and the other filters.
- Each row shows a country tag. The lead page and the inbox panel show "Abroad · UAE · 10:42 pm there", so nobody calls a buyer at 3 am.

## 3. Approvals and a project page

**Projects → ⋯ → Approvals and buyer page** (`/projects/<id>/approvals`):

- Owners list each approval: what it is (NOC, layout plan…), who issued it (LDA, RDA, CDA…), the reference number, the date, a link to the authority's own page where buyers can check it, and an optional copy of the document. Links must be https. A project can list up to 20.
- **Project page for buyers**: turn it on to get a link `/p/<token>`. It shows the project, its free units and starting price (from the unit list) and the approvals, plus an "Ask on WhatsApp" button when a WhatsApp number is connected. Turning it off kills the link, and turning it on again makes a new one. It only shows while the project is live and public, and search engines are told not to index it.
- Payment-plan pages show the project's approvals too.
- The AI gets each project's approvals and page link from `list_projects`. It is told to claim only approvals that are listed, and to share the page so buyers can check them.

Agents can see approvals but can't change them, because they are the company's claims about the project's legal status.
