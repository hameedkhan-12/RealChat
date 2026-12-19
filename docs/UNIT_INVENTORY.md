# Unit inventory

Each project can keep a list of its units (apartment B-704, plot 112, shop
G-3) with price and status. When a project has a unit list, the AI assistant
offers buyers only units that are free right now, at the listed price.

Open it from **Projects → Units** on any project.

## Adding units

- **One at a time:** Add unit. Price can be written as `25000000`, `2.5 crore` or `90 lakh`.
- **CSV price list:** columns `code` and `price` are required; `kind`, `bedrooms`, `size`, `floor`,
  `block` (tower/street), `status` (`available` or `sold`), `features` and `floor_plan` (an https link)
  are optional. Common Pakistani headers also work (`unit`, `type`, `beds`, `area`, `tower`).
  The import shows what it would create and update first, then imports all rows or none.
  A row with an existing code updates that unit, so re-importing the latest price list keeps it current.

Owners manage the list. Every team member can see it, hold units and record sales.

## Hold, sold, available

| Action | What happens |
| --- | --- |
| **Hold** | For 1 to 30 days, optionally for a buyer (their lead shows "Unit held"). The AI stops offering it. When the days run out the unit is available again by itself. |
| **Sold** | Optionally to a buyer (their lead shows "Unit sold"). A lead in Negotiation is marked Won, so the sale counts in reports. |
| **Make available** | Releases a hold or undoes a sale entered by mistake. |

Holding and selling are atomic: if two people press Hold on the same unit at
the same moment, one gets it and the other is told it was just taken.

## What the AI does

- `list_projects` now shows, for projects with a unit list, how many units are available and the lowest available price.
- `find_units` searches free units by project, kind, bedrooms and budget ("2 crore", "90 lakh"), cheapest first, and returns
  the unit, size, floor, tower, price in PKR and in crore/lakh, features and floor-plan link.
- The assistant is told never to name a unit, size or price as available unless `find_units` returned it,
  and to suggest at most three units. Held and sold units are never shown to it.
- Companies without a unit list keep working as before (knowledge and project prices).

## Payment plans

On a lead, **New payment plan → Project** now offers that project's available units. Picking one fills in the unit,
details and price.
