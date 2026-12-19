import { CHANNEL_LABELS, formatChange, formatDuration, plural, share } from '@/lib/sales-report'
import type { SalesReport } from '@/server/reports/sales'
import { renderEmailLayout } from './email-layout'

function withChange(current: number, previous: number): string {
  const c = formatChange(current, previous)
  if (c.text === 'new') return `${current} (none the week before)`
  return c.text && c.text !== 'same' ? `${current} (${c.text} vs last week)` : String(current)
}

function weekLabel(r: SalesReport): string {
  const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: r.range.timezone })
  return `${fmt(new Date(r.range.from))} – ${fmt(new Date(Date.parse(r.range.to) - 1))}`
}

/** The Monday-morning email: last week's sales numbers with a link to the full report. */
export function buildWeeklyReportEmail(ctx: { companyName: string; report: SalesReport; reportUrl: string }) {
  const r = ctx.report
  const f = r.funnel
  const p = r.previous
  const highlights: string[] = []
  if (r.afterHours.leads > 0) highlights.push(`${r.afterHours.leads} of your ${r.afterHours.ofTotal} new leads came in while the office was closed.`)
  if (r.ai && r.ai.handledAlone > 0) highlights.push(`The AI assistant handled ${plural(r.ai.handledAlone, 'conversation')} without your team.`)
  if (r.speed.unanswered > 0) highlights.push(`${plural(r.speed.unanswered, 'conversation')} got no reply. Check the inbox.`)

  return {
    subject: `${plural(f.capturedLeads, 'lead')}, ${plural(f.siteVisitsScheduled, 'visit')}, ${plural(f.convertedLeads, 'deal')} last week · ${ctx.companyName}`,
    ...renderEmailLayout({
      companyName: ctx.companyName,
      heading: `Your week in sales: ${weekLabel(r)}`,
      intro: highlights.length ? highlights.join(' ') : null,
      rows: [
        { label: 'Conversations', value: withChange(f.conversations, p.conversations) },
        { label: 'New leads', value: withChange(f.capturedLeads, p.capturedLeads) },
        { label: 'Qualified', value: withChange(f.qualifiedLeads, p.qualifiedLeads) },
        { label: 'Visits booked', value: withChange(f.siteVisitsScheduled, p.siteVisitsScheduled) },
        { label: 'Visits done', value: withChange(f.siteVisitsCompleted, p.siteVisitsCompleted) },
        { label: 'Deals won', value: withChange(f.convertedLeads, p.convertedLeads) },
        { label: 'Typical first reply', value: formatDuration(r.speed.medianFirstReplySeconds) },
      ],
      sections: [
        {
          title: 'Where leads came from',
          rows: r.channels.map((c) => ({ label: CHANNEL_LABELS[c.channel] ?? c.channel, value: `${plural(c.leads, 'lead')}, ${plural(c.visits, 'visit')}, ${c.won} won` })),
        },
        {
          title: 'Payment-plan links and old leads',
          rows: [
            ...(r.paymentPlans.created
              ? [{ label: 'Payment plans sent', value: `${r.paymentPlans.created}, ${share(r.paymentPlans.opened, r.paymentPlans.created)}% opened, ${plural(r.paymentPlans.visitsBooked, 'visit')} booked` }]
              : []),
            ...(r.oldLeads.messaged || r.oldLeads.replied
              ? [{ label: 'Old leads', value: `${r.oldLeads.messaged} messaged, ${r.oldLeads.replied} replied, ${r.oldLeads.stillLooking} still looking` }]
              : []),
          ],
          empty: 'None sent last week.',
        },
        {
          title: 'Team',
          rows: r.team.slice(0, 10).map((t) => ({
            label: t.name,
            value: `${plural(t.leads, 'lead')}, ${plural(t.visits, 'visit')}, ${t.won} won${t.medianReplySeconds != null ? `, replies in ${formatDuration(t.medianReplySeconds)}` : ''}`,
          })),
          empty: 'No leads were assigned last week.',
        },
      ],
      cta: { label: 'Open the full report', url: ctx.reportUrl },
      footer: `Weekly report from RealChat for ${ctx.companyName}. Turn it off in Settings > Follow-ups.`,
    }),
  }
}
