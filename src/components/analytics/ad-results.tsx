'use client'

import { useState } from 'react'
import Link from 'next/link'
import { onSaveCampaignSpend } from '@/actions/ads'
import type { AdResultRow } from '@/server/meta-conversions'

const rupees = (n: number) => `Rs ${Math.round(n).toLocaleString('en-PK')}`
const per = (spend: number | null, count: number) => (spend && count > 0 ? rupees(spend / count) : '–')

/**
 * Which ads bring buyers: per campaign, since it started, how many leads came,
 * booked a visit, came to the site and bought, and, once the owner enters the
 * spend, what each of those cost.
 */
export function AdResults({
  domainId,
  initial,
  metaConnected,
  settingsHref,
}: {
  domainId: string
  initial: AdResultRow[]
  metaConnected: boolean
  settingsHref: string
}) {
  const [rows, setRows] = useState(initial)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)

  const save = async (campaign: string) => {
    const amount = Number(draft.replace(/[^\d]/g, '') || '0')
    setError(null)
    const res = await onSaveCampaignSpend(domainId, campaign, amount)
    if (!res.ok) {
      setError('Could not save the amount. Try again.')
      return
    }
    setRows((prev) => prev.map((r) => (r.campaign === campaign ? { ...r, spend: amount || null } : r)))
    setEditing(null)
  }

  return (
    <section className="overflow-hidden rounded-lg border bg-card" aria-labelledby="ad-results-title">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
        <div>
          <h2 id="ad-results-title" className="font-semibold">Which ads bring buyers</h2>
          <p className="text-xs text-muted-foreground">
            Every campaign since it started, by the last ad a lead came from. Enter what you spent to see the cost of each
            site visit and sale.
          </p>
        </div>
        <Link
          href={settingsHref}
          className="text-xs font-medium text-primary hover:underline"
        >
          {metaConnected ? 'Meta reporting is on' : 'Report visits to Meta'}
        </Link>
      </div>
      {error && <p className="border-b bg-red-50 px-4 py-2 text-xs text-red-700">{error}</p>}
      {rows.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          No campaign leads yet. Ads need a <code>utm_campaign</code> in their link (Facebook: add{' '}
          <code>utm_source=facebook&amp;utm_campaign={'{{campaign.name}}'}</code> under URL parameters).
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Campaign</th>
                <th className="px-4 py-2 text-right font-medium">Leads</th>
                <th className="px-4 py-2 text-right font-medium">Visits booked</th>
                <th className="px-4 py-2 text-right font-medium">Visits done</th>
                <th className="px-4 py-2 text-right font-medium">Sales</th>
                <th className="px-4 py-2 text-right font-medium">Spent</th>
                <th className="px-4 py-2 text-right font-medium">Per lead</th>
                <th className="px-4 py-2 text-right font-medium">Per visit</th>
                <th className="px-4 py-2 text-right font-medium">Per sale</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.campaign} className="border-t">
                  <td className="max-w-[16rem] truncate px-4 py-2" title={row.campaign}>{row.campaign}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{row.leads}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{row.visitsBooked}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{row.visitsDone}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{row.sales}</td>
                  <td className="px-4 py-2 text-right">
                    {editing === row.campaign ? (
                      <form
                        className="flex items-center justify-end gap-1"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void save(row.campaign)
                        }}
                      >
                        <input
                          autoFocus
                          inputMode="numeric"
                          aria-label={`Amount spent on ${row.campaign}, in rupees`}
                          value={draft}
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => e.key === 'Escape' && setEditing(null)}
                          className="w-28 rounded border bg-background px-2 py-1 text-right text-sm"
                          placeholder="Rs"
                        />
                        <button type="submit" className="rounded px-2 py-1 text-xs font-medium text-primary hover:bg-muted">
                          Save
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(row.campaign)
                          setDraft(row.spend ? String(row.spend) : '')
                        }}
                        className="rounded px-1 tabular-nums hover:bg-muted"
                      >
                        {row.spend ? rupees(row.spend) : <span className="text-xs text-primary">Add</span>}
                      </button>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{per(row.spend, row.leads)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{per(row.spend, row.visitsDone)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{per(row.spend, row.sales)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
