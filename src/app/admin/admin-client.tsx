'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { onAdminDismissRequest, onAdminSetPlan } from '@/actions/billing'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PLANS, resolvePlan, type PlanLimits, type PlanTier, type SubscriptionStatus } from '@/lib/plans'
import { cn } from '@/lib/utils'

type Row = {
  id: string
  name: string
  createdAt: Date
  plan: PlanTier
  subscriptionStatus: SubscriptionStatus
  trialEndsAt: Date | null
  currentPeriodEnd: Date | null
  owner: { fullname: string; email: string | null } | null
  pendingRequest: { id: string; plan: PlanTier; note: string | null; createdAt: Date } | null
  usage: PlanLimits
}

const TIERS: PlanTier[] = ['TRIAL', 'STARTER', 'GROWTH', 'AGENCY']
const STATUSES: SubscriptionStatus[] = ['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED']
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const toInput = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : '')
const plusDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
const selectClass = 'h-9 rounded-md border border-input bg-background px-2 text-sm'

function Editor({ row, onSaved }: { row: Row; onSaved: (row: Row) => void }) {
  const [plan, setPlan] = useState<PlanTier>(row.pendingRequest?.plan ?? row.plan)
  const [status, setStatus] = useState<SubscriptionStatus>(row.pendingRequest ? 'ACTIVE' : row.subscriptionStatus)
  const [until, setUntil] = useState(() =>
    row.pendingRequest ? plusDays(30) : toInput(status === 'TRIALING' ? row.trialEndsAt : row.currentPeriodEnd)
  )
  const [saving, setSaving] = useState(false)

  const save = async () => {
    setSaving(true)
    // End of the chosen day in Pakistan time (Asia/Karachi, UTC+5, no DST).
    const date = until ? new Date(`${until}T23:59:59+05:00`) : null
    const res = await onAdminSetPlan(row.id, { plan, status, until: date ? date.toISOString() : null })
    setSaving(false)
    if (!res.ok) return toast.error('Could not save the plan.')
    toast.success(`${row.name} is now on ${PLANS[plan].name} (${status.toLowerCase()}).`)
    onSaved({
      ...row,
      plan,
      subscriptionStatus: status,
      ...(status === 'TRIALING' ? { trialEndsAt: date } : { currentPeriodEnd: date }),
      pendingRequest: null,
    })
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Plan" className={selectClass} value={plan} onChange={(e) => setPlan(e.target.value as PlanTier)}>
        {TIERS.map((t) => (
          <option key={t} value={t}>
            {PLANS[t].name}
          </option>
        ))}
      </select>
      <select aria-label="Status" className={selectClass} value={status} onChange={(e) => setStatus(e.target.value as SubscriptionStatus)}>
        {STATUSES.map((s) => (
          <option key={s} value={s}>
            {s.replace('_', ' ').toLowerCase()}
          </option>
        ))}
      </select>
      <Input
        aria-label={status === 'TRIALING' ? 'Trial ends' : 'Paid until'}
        type="date"
        className="h-9 w-40"
        value={until}
        onChange={(e) => setUntil(e.target.value)}
      />
      <Button size="sm" onClick={save} disabled={saving}>
        {saving && <Loader2 className="size-4 animate-spin" aria-hidden />} Save
      </Button>
    </div>
  )
}

export function AdminClient({ initial }: { initial: Row[] }) {
  const [rows, setRows] = useState(initial)
  const [query, setQuery] = useState('')
  const replace = (row: Row) => setRows((all) => all.map((r) => (r.id === row.id ? row : r)))
  const requests = rows.filter((r) => r.pendingRequest)
  const q = query.trim().toLowerCase()
  const shown = q ? rows.filter((r) => [r.name, r.owner?.fullname, r.owner?.email].some((v) => v?.toLowerCase().includes(q))) : rows

  const dismiss = async (row: Row) => {
    const res = await onAdminDismissRequest(row.pendingRequest!.id)
    if (!res.ok) return toast.error('Could not dismiss the request.')
    replace({ ...row, pendingRequest: null })
  }

  return (
    <div className="space-y-8">
      <section aria-labelledby="requests" className="space-y-3">
        <h2 id="requests" className="text-sm font-semibold">
          Upgrade requests <span className="text-muted-foreground">({requests.length})</span>
        </h2>
        {requests.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-card px-4 py-6 text-center text-sm text-muted-foreground">No open requests.</p>
        ) : (
          <ul className="space-y-3">
            {requests.map((row) => (
              <li key={row.id} className="space-y-3 rounded-xl border bg-card p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm">
                    <span className="font-semibold">{row.name}</span> wants <span className="font-semibold">{PLANS[row.pendingRequest!.plan].name}</span>
                    <span className="text-muted-foreground">
                      {' '}
                      · {row.owner?.fullname} {row.owner?.email ? `(${row.owner.email})` : ''} · {dateFmt.format(new Date(row.pendingRequest!.createdAt))}
                    </span>
                  </p>
                  <Button size="sm" variant="ghost" onClick={() => dismiss(row)}>
                    Dismiss
                  </Button>
                </div>
                {row.pendingRequest!.note && <p className="text-sm text-muted-foreground">“{row.pendingRequest!.note}”</p>}
                <Editor row={row} onSaved={replace} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="all" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="all" className="text-sm font-semibold">
            All workspaces <span className="text-muted-foreground">({rows.length})</span>
          </h2>
          <Input placeholder="Search name or owner" className="h-9 w-64" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">Workspace</th>
                <th className="px-4 py-2 font-medium">Plan now</th>
                <th className="px-4 py-2 font-medium">Usage (AI / sites / seats / WA)</th>
                <th className="px-4 py-2 font-medium">Change plan</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {shown.map((row) => {
                const state = resolvePlan(row)
                const l = state.plan.limits
                const u = row.usage
                return (
                  <tr key={row.id} className="align-top">
                    <td className="px-4 py-3">
                      <p className="font-medium">{row.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {row.owner?.email ?? row.owner?.fullname ?? 'No owner'} · since {dateFmt.format(new Date(row.createdAt))}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <p className={cn('font-medium', state.lapsed && 'text-destructive')}>
                        {PLANS[row.plan].name} · {state.lapsed ? 'paused' : row.subscriptionStatus.replace('_', ' ').toLowerCase()}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {row.subscriptionStatus === 'TRIALING'
                          ? row.trialEndsAt
                            ? `Trial ends ${dateFmt.format(new Date(row.trialEndsAt))}`
                            : 'Trial, no end date'
                          : row.currentPeriodEnd
                            ? `Paid until ${dateFmt.format(new Date(row.currentPeriodEnd))}`
                            : ''}
                      </p>
                    </td>
                    <td className="px-4 py-3 tabular-nums text-muted-foreground">
                      {u.aiReplies}/{l.aiReplies} · {u.websites}/{l.websites} · {u.seats}/{l.seats} · {u.whatsappNumbers}/{l.whatsappNumbers}
                    </td>
                    <td className="px-4 py-3">
                      <Editor key={`${row.plan}-${row.subscriptionStatus}`} row={row} onSaved={replace} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
