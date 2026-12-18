'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { ChevronRight, Plus, RotateCcw } from 'lucide-react'
import { onCreateReactivationCampaign } from '@/actions/reactivation'
import { Button } from '@/components/ui/button'
import { planErrorText } from '@/lib/plans'
import { cn } from '@/lib/utils'

type Counts = Partial<Record<string, number>>
type Campaign = { id: string; name: string; status: string; createdAt: Date | string; counts: Counts }

export const CAMPAIGN_STATUS: Record<string, { label: string; className: string }> = {
  DRAFT: { label: 'Draft', className: 'bg-muted text-muted-foreground ring-border' },
  RUNNING: { label: 'Sending', className: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20' },
  PAUSED: { label: 'Paused', className: 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20' },
  COMPLETED: { label: 'Finished', className: 'bg-primary/10 text-primary ring-primary/20' },
}

const sum = (c: Counts, ...keys: string[]) => keys.reduce((n, k) => n + (c[k] ?? 0), 0)

export function CampaignList({ domainId, campaigns }: { domainId: string; campaigns: Campaign[] }) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const res = await onCreateReactivationCampaign(domainId, name)
    setBusy(false)
    if (!res.ok) return setError(planErrorText(res.error) ?? 'Could not create the campaign.')
    router.push(`/reactivation/${res.data.id}`)
  }

  return (
    <div className="space-y-6">
      <section className="rounded-xl border bg-card p-5 shadow-xs">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <RotateCcw className="size-5" aria-hidden />
          </span>
          <div>
            <h2 className="font-semibold">Bring old leads back</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Import the leads your team collected over the years, or pick the ones that went quiet here. RealChat messages a few of them each
              day on WhatsApp to ask if they are still looking. Replies go to your AI assistant (or your team), and anyone who says stop is
              never messaged again.
            </p>
          </div>
        </div>
        <form onSubmit={create} className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input
            required
            minLength={2}
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Campaign name, e.g. 2023 DHA enquiries"
            aria-label="Campaign name"
            className="h-9 flex-1 rounded-lg border bg-background px-3 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
          <Button type="submit" disabled={busy} className="gap-2">
            <Plus className="size-4" /> {busy ? 'Creating…' : 'New campaign'}
          </Button>
        </form>
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      </section>

      {campaigns.length > 0 && (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card shadow-xs">
          {campaigns.map((c) => {
            const total = sum(c.counts, 'QUEUED', 'SENT', 'REPLIED', 'INTERESTED', 'NOT_INTERESTED', 'OPTED_OUT', 'SKIPPED', 'FAILED')
            const sent = sum(c.counts, 'SENT', 'REPLIED', 'INTERESTED', 'NOT_INTERESTED', 'OPTED_OUT')
            const replied = sum(c.counts, 'REPLIED', 'INTERESTED', 'NOT_INTERESTED')
            const status = CAMPAIGN_STATUS[c.status] ?? CAMPAIGN_STATUS.DRAFT!
            return (
              <li key={c.id}>
                <Link href={`/reactivation/${c.id}`} className="flex items-center gap-4 px-5 py-4 transition-colors hover:bg-muted/50">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-medium">{c.name}</span>
                      <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset', status.className)}>{status.label}</span>
                    </span>
                    <span className="mt-1 block text-sm text-muted-foreground tabular-nums">
                      {total} leads · {sent} messaged · {replied} replied · {c.counts.INTERESTED ?? 0} still looking
                    </span>
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
