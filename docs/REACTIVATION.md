# Bringing old leads back

Old leads are people who asked about a property months ago and went quiet.
RealChat sends each of them one polite WhatsApp message, and the AI agent
takes over the chat as soon as they reply, so the sales team only talks to
people who are still looking.

Owners find it in the sidebar under **Sales → Old leads**. It needs the
`followUps` plan feature (trial, Growth and Agency) and a connected WhatsApp
number.

## How it works

1. **Create a campaign** and give it a name.
2. **Add leads**, in either or both ways:
   - **Import a CSV** with `name,phone` and, optionally, `email`, `project`,
     `notes` and `last_contacted` (YYYY-MM-DD). Local numbers such as
     `0300 1234567` become `923001234567`. A number that already belongs to a
     buyer reuses that buyer; nothing is duplicated. Imported people are saved
     as contacted leads with a closed chat, so they do not show up as new
     inbox chats or trigger new-lead alerts.
   - **Add quiet leads** already in RealChat: leads not converted or lost with
     no message in the last 30 days.
3. **Pick an approved template** and map each variable to the buyer's first or
   full name, your company name, the project they asked about, or fixed text.
   The page shows a live preview.
4. **Set a daily limit** (default 50) and press **Start**.

The communications cron sends at most 10 messages per run, only between
10:00 and 20:00 in the workspace's time zone, and never above the daily
limit. Starting slowly protects your number's quality rating.

## Template

WhatsApp only allows templates for a first message after 24 hours, so create
a **Marketing** template in Meta, for example `lead_check_in`:

> Assalam o Alaikum {{1}}, this is {{2}}. Some time ago you asked us about a
> property. Are you still looking? Reply YES and we'll share what's new, or
> STOP and we won't message you again.

Always offer a way to stop. Meta can limit or block numbers whose messages
people report.

## Who is skipped

Before sending, each person is checked again. They are skipped, with the
reason shown on the campaign page, when they:

- asked not to be contacted (from any campaign),
- have no valid WhatsApp number,
- are already a customer (lead converted),
- chatted with you in the last 30 days,
- were re-contacted by another campaign in the last 30 days.

A failed send is marked **Could not send** with Meta's error code and is not
retried automatically.

## Replies

- **STOP** in English, Urdu or Roman Urdu (stop, unsubscribe, band karo, mat
  bhejo, nahi chahiye, بند کرو …) marks the person as **Asked to stop**,
  stops their follow-ups, closes the chat and sends one short confirmation.
  They are never messaged by a campaign again.
- **Any other reply** marks them **Replied** and reopens the chat. If the AI
  agent is on, it answers with the context that this is an old lead being
  re-contacted, qualifies them and offers a site visit. Otherwise the chat
  waits for an agent.

Agents can mark each person **Still looking** or **Not interested** from the
campaign page. The page counts replies and site visits booked since the
campaign started.
