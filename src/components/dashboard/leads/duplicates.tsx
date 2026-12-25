'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { onMergeLeads } from '@/actions/leads/duplicates'
import { LEAD_STAGE_LABELS } from '@/lib/lead-stages'
import type { DuplicateLead, DuplicateGroup } from '@/server/duplicates'

/** Same text on the server and in the browser. */
const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const CHANNEL: Record<string, string> = { WIDGET: 'Website chat', WHATSAPP: 'WhatsApp' }
const REASON: Record<string, string> = { 'same contact': 'same buyer record', phone: 'same phone', email: 'same email' }

const MERGE_ERRORS: Record<string, string> = {
  LEAD_MERGE_KEEP_CONVERTED: 'Keep the lead that bought: merge the other one into it.',
  LEAD_ALREADY_MERGED: 'One of these was already merged. Refresh the page.',
}

function describe(d: DuplicateLead) {
  return [CHANNEL[d.channel] ?? d.channel, LEAD_STAGE_LABELS[d.status], d.agent ? d.agent.fullname : 'No agent'].join(' · ')
}

/**
 * On a lead's page: "this buyer may already be a lead", with the other
 * leads, who has them, and (for owners) a two-step merge.
 */
export function DuplicateBanner({
  leadId,
  matches,
  canMerge,
}: {
  leadId: string
  matches: DuplicateLead[]
  canMerge: boolean
}) {
  const router = useRouter()
  const [confirm, setConfirm] = useState<{ keep: string; merge: string; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (matches.length === 0) return null

  const merge = async () => {
    if (!confirm) return
    setBusy(true)
    setError(null)
    const res = await onMergeLeads(confirm.keep, confirm.merge)
    setBusy(false)
    if (!res.ok) return setError(MERGE_ERRORS[res.error] ?? 'Could not merge. Try again.')
    setConfirm(null)
    router.push(`/leads/${res.data.customerId}`)
    router.refresh()
  }

  return (
    <section role="note" aria-label="Possible duplicate" className="mx-4 mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-100 md:mx-6">
      <p className="font-medium">
        {matches.length === 1 ? 'This buyer is already a lead' : `This buyer is already ${matches.length} other leads`}
      </p>
      <ul className="mt-2 space-y-2">
        {matches.map((m) => (
          <li key={m.leadId} className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <Link href={`/leads/${m.customerId}`} className="font-medium underline-offset-2 hover:underline">
                {m.name}
              </Link>
              <span className="text-xs opacity-80"> · {describe(m)} · {m.matchedBy.map((r) => REASON[r]).join(', ')}</span>
            </div>
            {canMerge && (
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({ keep: leadId, merge: m.leadId, text: `Keep this lead and close ${m.name}'s other lead as a duplicate?` })
                  }
                >
                  Merge into this one
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({ keep: m.leadId, merge: leadId, text: `Keep ${m.name}'s earlier lead${m.agent ? ` with ${m.agent.fullname}` : ''} and close this one as a duplicate?` })
                  }
                >
                  Keep that one
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {!canMerge && <p className="mt-2 text-xs opacity-80">Ask the owner to merge them so only one agent follows up.</p>}
      {confirm && (
        <div className="mt-3 rounded-md border border-amber-300 bg-background p-3 text-foreground dark:border-amber-700/60">
          <p>{confirm.text}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Chats, answers, bookings and open follow-ups move to the kept lead. The closed one stays in history as Lost: Duplicate.
          </p>
          <div className="mt-2 flex gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void merge()}>
              {busy ? 'Merging…' : 'Merge'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-700 dark:text-red-300">{error}</p>}
    </section>
  )
}

/** The owner's list of every set of leads that look like one buyer. */
export function DuplicateGroups({ initial }: { initial: DuplicateGroup[] }) {
  const router = useRouter()
  const [groups, setGroups] = useState(initial)
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const mergeGroup = async (group: DuplicateGroup) => {
    const keepId = keep[group.key] ?? defaultKeep(group)
    setBusy(group.key)
    setMessage(null)
    for (const lead of group.leads) {
      if (lead.leadId === keepId) continue
      const res = await onMergeLeads(keepId, lead.leadId)
      if (!res.ok) {
        setBusy(null)
        setMessage(MERGE_ERRORS[res.error] ?? `Could not merge ${lead.name}. Try again.`)
        router.refresh()
        return
      }
    }
    setBusy(null)
    setGroups((prev) => prev.filter((g) => g.key !== group.key))
    setMessage('Merged.')
    router.refresh()
  }

  if (groups.length === 0) {
    return <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">No duplicate buyers right now.</p>
  }

  return (
    <div className="flex flex-col gap-4">
      {message && <p role="status" className="text-sm">{message}</p>}
      {groups.map((group) => {
        const keepId = keep[group.key] ?? defaultKeep(group)
        return (
          <section key={group.key} className="overflow-hidden rounded-lg border bg-card">
            <ul>
              {group.leads.map((lead, i) => (
                <li key={lead.leadId} className={`flex flex-wrap items-center gap-3 px-4 py-3 ${i ? 'border-t' : ''}`}>
                  <input
                    type="radio"
                    name={`keep-${group.key}`}
                    aria-label={`Keep ${lead.name}'s ${CHANNEL[lead.channel] ?? ''} lead`}
                    checked={keepId === lead.leadId}
                    onChange={() => setKeep((prev) => ({ ...prev, [group.key]: lead.leadId }))}
                  />
                  <div className="min-w-0 flex-1">
                    <Link href={`/leads/${lead.customerId}`} className="font-medium hover:underline">
                      {lead.name}
                    </Link>
                    <p className="text-xs text-muted-foreground">
                      {describe(lead)} · {[lead.phone, lead.email].filter(Boolean).join(' · ') || 'no contact'}
                      {lead.matchedBy.length > 0 && <> · {lead.matchedBy.map((r) => REASON[r]).join(', ')}</>}
                    </p>
                  </div>
                  <span className="text-xs text-muted-foreground">{DATE.format(new Date(lead.createdAt))}</span>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between gap-2 border-t bg-muted/30 px-4 py-2">
              <p className="text-xs text-muted-foreground">The picked lead keeps its stage and agent. The others close as Lost: Duplicate.</p>
              <Button type="button" size="sm" disabled={busy !== null} onClick={() => void mergeGroup(group)}>
                {busy === group.key ? 'Merging…' : `Merge ${group.leads.length} into one`}
              </Button>
            </div>
          </section>
        )
      })}
    </div>
  )
}

/** The default to keep: a lead that bought, else the first with an agent, else the oldest. */
function defaultKeep(group: DuplicateGroup): string {
  return (
    group.leads.find((l) => l.status === 'CONVERTED') ??
    group.leads.find((l) => l.agent) ??
    group.leads[0]
  ).leadId
}
