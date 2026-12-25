'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { onDismissUnitMatch, onSendUnitMatch } from '@/actions/unit-matches'
import { LEAD_STAGE_LABELS } from '@/lib/lead-stages'
import { PLAN_ERROR_MESSAGES } from '@/lib/plans'
import type { UnitMatchGroup } from '@/server/unit-matches'

const REASON: Record<string, string> = {
  NEW_UNIT: 'New unit',
  AVAILABLE_AGAIN: 'Available again',
  PRICE_DROP: 'Price dropped',
}
const ERRORS: Record<string, string> = {
  UNIT_NOT_AVAILABLE: 'This unit was just held or sold.',
  MATCH_NO_CONTACT: 'No WhatsApp or email for this buyer. Call them instead.',
  MATCH_OPTED_OUT: 'This buyer asked not to be messaged.',
  MATCH_ALREADY_HANDLED: 'Someone already sent or dismissed this.',
  MATCH_NOT_YOURS: 'This buyer belongs to another agent.',
  ...PLAN_ERROR_MESSAGES,
}
const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/** Free units that fit waiting buyers, one card per unit. */
export function UnitMatchesClient({
  domainId,
  groups: initial,
  show,
  whatsapp,
}: {
  domainId: string
  groups: UnitMatchGroup[]
  show: 'open' | 'sent'
  whatsapp: boolean
}) {
  const [groups, setGroups] = useState(initial)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const settle = (matchId: string, patch: Partial<UnitMatchGroup['buyers'][number]> | null) =>
    setGroups((prev) =>
      prev
        .map((g) => ({
          ...g,
          buyers: patch
            ? g.buyers.map((b) => (b.matchId === matchId ? { ...b, ...patch } : b))
            : g.buyers.filter((b) => b.matchId !== matchId),
        }))
        .filter((g) => g.buyers.length > 0)
    )

  const send = async (matchId: string): Promise<boolean> => {
    const res = await onSendUnitMatch(domainId, matchId)
    if (!res.ok) {
      setMessage(ERRORS[res.error] ?? 'Could not send. Try again.')
      return false
    }
    settle(matchId, { status: 'SENT', sentVia: res.data.channel, sentAt: new Date() })
    return true
  }

  const sendOne = async (matchId: string) => {
    setBusy(matchId)
    setMessage(null)
    if (await send(matchId)) setMessage('Sent.')
    setBusy(null)
  }

  const sendAll = async (group: UnitMatchGroup) => {
    setBusy(group.unit.id)
    setMessage(null)
    let sent = 0
    for (const b of group.buyers.filter((x) => x.status === 'OPEN')) {
      if (await send(b.matchId)) sent++
    }
    setBusy(null)
    setMessage(`Sent to ${sent} buyer${sent === 1 ? '' : 's'}.`)
  }

  const dismiss = async (matchId: string) => {
    setBusy(matchId)
    setMessage(null)
    const res = await onDismissUnitMatch(domainId, matchId)
    setBusy(null)
    if (!res.ok) return setMessage(ERRORS[res.error] ?? 'Could not dismiss. Try again.')
    settle(matchId, null)
  }

  return (
    <div className="flex flex-col gap-4">
      {show === 'open' && (
        <p className="text-sm text-muted-foreground">
          When a unit is added, comes back on sale or gets cheaper, RealChat looks for buyers who are still looking and
          whose project, budget and type it fits. Messages go {whatsapp ? 'on WhatsApp, or by email for buyers without a phone' : 'by email until the WhatsApp template unit_available is approved (see the guide)'}.
        </p>
      )}
      {message && <p role="status" className="text-sm">{message}</p>}
      {groups.length === 0 && (
        <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">
          {show === 'open'
            ? 'No matches right now. They appear here a minute or two after a unit is added, released or repriced.'
            : 'Nothing sent yet.'}
        </p>
      )}
      {groups.map((g) => {
        const open = g.buyers.filter((b) => b.status === 'OPEN').length
        return (
          <section key={g.unit.id} className="overflow-hidden rounded-lg border bg-card" aria-label={g.unit.title}>
            <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
              <div>
                <p className="font-semibold">
                  {g.unit.title} <span className="font-normal text-muted-foreground">· {g.unit.project}</span>
                </p>
                <p className="text-sm text-muted-foreground">
                  {g.unit.price}
                  {g.unit.size ? ` · ${g.unit.size}` : ''}
                  <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                    {REASON[g.unit.reason]}
                  </span>
                </p>
              </div>
              {open > 1 && (
                <Button type="button" size="sm" disabled={busy !== null} onClick={() => void sendAll(g)}>
                  {busy === g.unit.id ? 'Sending…' : `Send to all ${open}`}
                </Button>
              )}
            </div>
            <ul>
              {g.buyers.map((b, i) => (
                <li key={b.matchId} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${i ? 'border-t' : ''}`}>
                  <div className="min-w-0 flex-1">
                    <Link href={`/leads/${b.customerId}`} className="font-medium hover:underline">
                      {b.name}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {[b.budget && `Budget ${b.budget}`, b.wants, LEAD_STAGE_LABELS[b.stage], b.agent ?? 'No agent', b.contact].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {b.status === 'SENT' ? (
                    <span className="text-xs text-muted-foreground">
                      Sent {b.sentVia === 'WHATSAPP' ? 'on WhatsApp' : 'by email'}
                      {b.sentAt ? ` · ${DATE.format(new Date(b.sentAt))}` : ''}
                    </span>
                  ) : (
                    <div className="flex gap-2">
                      <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void sendOne(b.matchId)}>
                        {busy === b.matchId ? 'Sending…' : 'Send'}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => void dismiss(b.matchId)}>
                        Not a fit
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
