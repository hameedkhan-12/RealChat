# AI sales agent

RealChat's AI sales agent answers visitors on the website chat and on WhatsApp in
Urdu, English or Roman Urdu. It uses only the workspace's own knowledge and
projects, saves what it learns about the visitor, books visits and hands the
chat to the sales team when it should.

## Turn it on

1. Set `ANTHROPIC_API_KEY` on the server (optional: `AI_AGENT_MODEL`, default
   `claude-opus-5-5`; `AI_AGENT_EFFORT`, default `medium`).
2. In **Settings > AI sales agent**, an owner turns it on, sets the replies per
   month and, optionally, instructions (tone, what to promote).

With the agent off, or with no key, the website chat keeps the knowledge-only
answers and WhatsApp chats go straight to the team, as before.

## Pilot: going live on one website

1. **Load inventory and FAQs.** On the Projects and Knowledge pages, import a CSV
   (each page has a template). The file is checked first and shows what it
   would create or update and any row errors; nothing changes until you press
   Import, and then all rows go in or none. Projects match by slug or name and
   default to active. FAQs can use `question,answer` or `title,content`, with an
   optional `project` (name, slug or alias) and `category`.
2. **Follow the go-live checklist** at the top of Settings > AI sales agent:
   provider key, projects, 10+ FAQs, working hours, team emails, test chat,
   widget installed, agent on, and optionally WhatsApp.
3. **Use the test chat** (owners, in the same section). It uses the real prompt,
   tools, knowledge and the instructions in the form (even unsaved), as website
   chat or WhatsApp. Lead saves, bookings and handoffs are simulated, so nothing
   reaches a customer or your team. It works with the agent still off, is
   limited to 20 messages a minute, and its usage is recorded as `preview`
   (not counted against the monthly limit). Each step shows which tools the
   agent called and what they returned.
4. Turn the agent on.

## What it can do (tools)

| Tool | Effect |
|---|---|
| `search_knowledge` | Searches approved knowledge, preferring the selected project |
| `list_projects` | Active, public projects with city, location and starting price |
| `save_lead_details` | Contact details and qualification (type, budget, purpose, timeline); links the project; creates the lead (and the `lead.created` webhook) |
| `find_visit_slots` | Open times from the workspace's availability |
| `book_visit` | Books atomically, emails the visitor and the team (`booking.created` webhook) |
| `handoff_to_human` | Moves the chat to the team, notifies them (`handoff.requested` webhook), notes the reason on the lead |

The model never supplies a workspace, room or customer id: every tool acts
inside the conversation it runs for. Writes are refused once a person has taken
the chat over, and a reply that finishes after a takeover is dropped.

## Flow

- **Website chat:** a visitor question runs the agent (up to 6 model calls) and
  returns its reply. If it hands off, the widget switches to "waiting for the
  team".
- **WhatsApp:** with the agent on, new chats start with the bot instead of
  waiting for the team. The reply runs after the webhook is acknowledged (or in
  the worker in queue mode) and is sent through the room's number. If the agent
  fails or is over its limit, the chat is handed to the team.

## Metering and limits

Each run writes an `AiUsageEvent` (tokens in, out and from cache, tool calls,
outcome). Replies and handoffs count against the monthly limit (UTC calendar
month). The settings page shows this month's numbers.

## Provider

`src/server/agent/provider.ts` is the seam. Claude is the shipped provider
(`src/server/agent/anthropic.ts`): adaptive thinking, strict tool schemas,
prompt caching of the tools and instructions, and Anthropic's server-side
refusal fallback (`fallbacks: "default"`), which retries a declined request on
a fallback model inside the same call. Another provider (for example a
customer's own key) can be added by implementing `AgentProvider`.
