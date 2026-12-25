# Duplicate buyers

The same buyer often reaches you more than once: a website chat today, a WhatsApp message next week, a reply to another agent's ad. Each arrival creates its own lead, so two agents can end up calling the same person and the reports count them twice. RealChat now spots these and lets the owner merge them.

## How a duplicate is recognised

Two leads are the same buyer when they share any of:

- the same buyer record (for example a website chat and a WhatsApp chat already linked to one person),
- the same phone number, in any format: `0300-1234567`, `03001234567`, `+92 300 1234567`, `0092 300 1234567` and `3001234567` all count as one number,
- the same email address (capital letters and spaces ignored).

Matching is transitive: if lead A shares a phone with B, and B shares an email with C, all three are one buyer.

The database keeps the match keys (`Customer.phoneKey`, `Customer.emailKey`) with a trigger, so every way a buyer arrives (widget, WhatsApp, imports, bookings) is covered. The same rules live in `src/lib/contact-keys.ts`.

## Repeat buyers go to their agent

When a new lead turns out to be someone already in your leads, and the earlier lead has an agent who is still on the team, the new lead is given to that agent, who gets the usual "lead assigned" email. The lead's timeline shows "Came back as a repeat buyer".

To turn this off: **Settings → Follow-ups → Repeat buyers go to their agent**.

WhatsApp also reuses the buyer record when a website visitor's phone number matches exactly one buyer, in any of the formats above. Earlier it only matched the exact same format.

## Seeing and merging duplicates

- **Leads page (owners):** a bar shows how many buyers are in your leads more than once, with a link to **Review duplicates**.
- **Leads → Duplicate buyers (owners):** each buyer's leads are grouped together. Pick the lead to keep and click **Merge**. The default pick is the lead that bought, then the first lead with an agent, then the oldest.
- **A lead's page (everyone):** a note says "This buyer is already a lead", with the other leads, their stage and their agent. Owners can **Merge into this one** or **Keep that one**. Agents see the note and can ask the owner.

## What a merge does

- The kept lead keeps its stage. It also keeps its agent; if it has none, it takes the other lead's agent.
- The other lead closes as **Lost: Duplicate** and points to the kept one. It stays in history but leaves the leads list, the pipeline and the duplicates list.
- When the two leads belong to different buyer records, everything moves to the kept buyer: chats, questionnaire answers, bookings, WhatsApp identities, open follow-ups, held units and payment-plan links. Missing name, email or phone are filled in from the other record. If the buyer asked to stop messages on either record, they stay opted out.
- The old buyer record is emptied and marked as merged, and links to it open the kept buyer.
- A lead that bought is never closed in favour of one that didn't. Keep the lead that bought.

A merge can't be undone from the app, so check the two leads first.
