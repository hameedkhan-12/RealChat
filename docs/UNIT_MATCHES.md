# Unit matches

When a unit becomes available, the buyers most likely to want it are usually already in your leads: they asked about that project or that budget weeks ago and are still looking. **Sales → Unit matches** finds them for you and lets your team send them the unit in one click.

## When RealChat looks

A database trigger flags a unit when:

- it is **added** (on the units page or in a CSV price list), unless it is added as sold,
- it **comes back on sale**: released from a hold, marked available after a sale fell through, or its hold **runs out**,
- its **price goes down**.

The communications cron (`/api/cron/communications`, every minute in production) then checks each flagged unit once it is actually free. A unit on hold is checked when the hold ends. Units that existed before this update are not flagged, so turning it on sends nothing by itself.

Only units in **active** projects are matched.

## Who counts as a waiting buyer

Leads that are still open (New through Negotiation), plus leads marked Lost in the last 6 months. Leads are left out if they already bought a unit, asked not to be messaged, or were merged as a duplicate.

A unit fits a buyer when all of these hold:

| What the buyer told us | Rule |
|---|---|
| Project | If they named one, it must be this unit's project. |
| Budget | "1 to 3 crore", "Under 1 crore", "Above 3 crore", "2-3 cr", "90 lakh" are all understood. The price must fall in the range, with about 10% stretch above the top and 15% below the bottom. |
| Type | If their answer names a kind (flat/apartment, house, villa, plot/marla/kanal, shop, office, penthouse, studio), the unit must be that kind. |
| Bedrooms | "2 bed", "3 bedroom", "2BHK" must match the unit's bedrooms when both are known. |

A buyer with no project and no readable budget is never matched, so people you know nothing about don't get every new unit. Up to 50 buyers are listed per unit, best fit first.

## Sending

On **Unit matches**, each unit has a card listing the buyers it fits, with their budget, stage, agent and contact details.

- **Send** sends that buyer the unit, its project, size and price. It goes on WhatsApp if a number is connected, the buyer has a phone and the template below is approved; otherwise by email. Each buyer gets each unit once. The lead's timeline shows "Sent a unit that fits".
- **Send to all** sends to every buyer on the card.
- **Not a fit** removes the buyer from the card.
- If the unit is held or sold before the message goes out, nothing is sent.

Agents see their own buyers and buyers with no agent; owners see everyone. Sending needs a plan with follow-ups (trial, Growth, Agency).

## WhatsApp template

Create this template in WhatsApp Manager → Message templates (category **Marketing**, language English). Settings → Follow-ups shows its status.

- Name: `unit_available`
- Body: `Hi {{1}}, good news: {{2}} is now available at {{3}} and fits what you were looking for. Reply here for the payment plan or to book a visit. {{4}}`
- `{{1}}` first name, `{{2}}` unit and project (for example "2-bed Apartment C-1204 at Skyline Heights"), `{{3}}` price, `{{4}}` company name.

Until it is approved, matches go by email.
