# Payment-plan links

Send a buyer a personal page showing the unit, its price and the installment
schedule, with a **Book a visit** button. The team sees each time the buyer
opens it. An open is a strong buying signal, so call while the plan is on
their screen.

## For the sales team

1. Open the lead (**Leads**, then the buyer) and find **Payment plans**.
2. Click **New payment plan**. Enter the unit, the project and the total
   price. Then set the down payment %, the number of installments and how
   often they fall due (monthly, quarterly or half-yearly), and the % due on
   possession. The schedule fills itself in. You can rename a row or change
   an amount; the payments must add up to the price.
3. Add an optional message and the date the offer is valid until (14 days by
   default), then click **Create link**. The link is copied for you.
4. Send it with **WhatsApp** (opens your WhatsApp with the buyer's number and a
   message ready) or paste it anywhere.

The card then shows **Not opened yet**, or **Opened 3× · last 10 min ago**.
The dot turns green for an hour after an open. **Booked a visit** appears if
the buyer booked from the page.

- The lead's **Sales activity** records the plan being sent, opened (at most
  once every 30 minutes), a visit being booked, and the plan being withdrawn.
- The first open emails the lead's owner. If the lead has no owner, the email
  goes to the website's notification emails.
- **Preview** (the eye icon) opens the page without counting an open.
- **Withdraw** (the bin icon) stops the link from opening, for example after a
  price change. Create a new plan instead of editing a sent one, so the buyer
  never sees numbers change under them.

## For the buyer

The link opens a clean, mobile-first page in the website's name. It shows the
unit, the total price (also in lakh or crore), each payment, your message and
the offer's end date. **Book a visit** lists open times for the next two weeks
from the website's availability. It asks for a name and phone number; an email
is optional and only used to send a calendar invite. The booking appears in
**Appointments** like any other, with the usual reminders. After the offer date
the page says the offer ended and booking is turned off.

## How opens are counted

- The page reports an open only after it has been visible for 1.5 seconds in
  a real browser. Link previews from WhatsApp, Facebook and Slack, and other
  crawlers, run no scripts and are also filtered by user agent. Hidden tabs
  don't count.
- Repeats from one network are rate-limited (10 per 10 minutes per link).
- Only counts and times are stored: no IP address, device or location.

## Security and privacy

- The link holds a 128-bit random token. It is the only key to the page, so
  share it only with the buyer.
- The page is `noindex` and sends no `Referer`. Unknown and withdrawn links
  look the same (404).
- Plans are tenant-scoped. Every team action checks website membership, and
  the table has the same row-level security policy as other tenant tables.

## Plans

Payment-plan links are included in the free trial, **Growth** and **Agency**
(`paymentPlans` in `src/lib/plans.ts`). Links already sent keep working if a
workspace's plan changes; only creating new ones is gated.
