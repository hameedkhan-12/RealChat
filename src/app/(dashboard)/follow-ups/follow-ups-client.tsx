'use client'

import Link from 'next/link'
import { useCallback, useState } from 'react'
import {
  onListLeadFollowUps,
  onCompleteLeadFollowUp,
  onCancelLeadFollowUp,
} from '@/actions/leads'

type Scope = 'today' | 'upcoming' | 'overdue' | 'completed'

type FollowUp = {
  id: string
  title: string
  description: string | null
  dueAt: string | Date
  status: string
  completedAt: string | Date | null
  reminderSentAt: string | Date | null
  assignedTo: { id: string; fullname: string } | null
  lead: {
    id: string
    status: string
    customer: { id: string; name: string | null; email: string | null; phone: string | null }
    project: { id: string; name: string } | null
  }
}

type Props = {
  domainId: string
  initial: {
    items: FollowUp[]
    nextCursor: string | null
    counts: { today: number; overdue: number; completed: number }
  }
}

const TABS: Array<{ key: Scope; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'completed', label: 'Completed' },
]

function formatDateTime(value: string | Date | null) {
  if (!value) return '—'
  const d = new Date(value)
  return isNaN(d.getTime()) ? '—' : d.toLocaleString()
}

export function FollowUpsClient({ domainId, initial }: Props) {
  const [scope, setScope] = useState<Scope>('today')
  const [items, setItems] = useState<FollowUp[]>(initial.items ?? [])
  const [nextCursor, setNextCursor] = useState<string | null>(initial.nextCursor ?? null)
  const [counts, setCounts] = useState(initial.counts)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (id: string, nextScope: Scope, append = false, cursor?: string | null) => {
      if (!id) return
      setLoading(true)
      setError(null)
      const res = await onListLeadFollowUps(id, { scope: nextScope }, cursor ?? undefined)
      if (res?.ok) {
        const data = res.data as any
        setItems((prev) => (append ? [...prev, ...(data.items ?? [])] : data.items ?? []))
        setNextCursor(data.nextCursor ?? null)
        setCounts(data.counts ?? { today: 0, overdue: 0, completed: 0 })
      } else {
        setError((res as any)?.error || 'Could not load follow-ups.')
      }
      setLoading(false)
    },
    []
  )

  const changeScope = (next: Scope) => {
    setScope(next)
    setItems([])
    setNextCursor(null)
    void load(domainId, next)
  }

  const complete = async (id: string) => {
    setBusy(id)
    const res = await onCompleteLeadFollowUp(id)
    if (!res?.ok) setError((res as any)?.error || 'Could not complete follow-up.')
    await load(domainId, scope)
    setBusy(null)
  }

  const cancel = async (id: string) => {
    setBusy(id)
    const res = await onCancelLeadFollowUp(id)
    if (!res?.ok) setError((res as any)?.error || 'Could not cancel follow-up.')
    await load(domainId, scope)
    setBusy(null)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Today <span className="font-semibold text-foreground">{counts.today}</span> · Overdue{' '}
          <span className={counts.overdue > 0 ? 'font-semibold text-rose-600 dark:text-rose-400' : 'font-semibold text-foreground'}>{counts.overdue}</span> · Done{' '}
          <span className="font-semibold text-foreground">{counts.completed}</span>
        </p>
        <button
          onClick={() => load(domainId, scope)}
          disabled={loading}
          className="inline-flex h-9 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium shadow-xs transition-colors hover:bg-accent disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="inline-flex gap-1 rounded-lg border bg-muted/50 p-1">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            onClick={() => changeScope(tab.key)}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              scope === tab.key ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {tab.label}
            {tab.key === 'overdue' && counts.overdue > 0 ? ` (${counts.overdue})` : ''}
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border bg-card shadow-xs">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="p-3 text-sm font-medium text-muted-foreground">Task</th>
              <th className="p-3 text-sm font-medium text-muted-foreground">Lead</th>
              <th className="p-3 text-sm font-medium text-muted-foreground">Project</th>
              <th className="p-3 text-sm font-medium text-muted-foreground">Agent</th>
              <th className="p-3 text-sm font-medium text-muted-foreground">Due</th>
              <th className="p-3 text-sm font-medium text-muted-foreground">Status</th>
              <th className="p-3 text-sm font-medium text-muted-foreground text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={7} className="p-6 text-center text-sm text-muted-foreground">
                  No {scope} follow-ups.
                </td>
              </tr>
            ) : (
              items.map((f) => (
                <tr key={f.id} className="border-b align-top hover:bg-muted/50">
                  <td className="p-3 text-sm">
                    <div className="font-medium">{f.title}</div>
                    {f.description && (
                      <div className="text-[11px] text-muted-foreground">{f.description}</div>
                    )}
                  </td>
                  <td className="p-3 text-sm">
                    <Link
                      href={`/leads/${f.lead.customer.id}`}
                      className="text-blue-600 hover:underline dark:text-blue-400"
                    >
                      {f.lead.customer.name || f.lead.customer.email || f.lead.customer.phone || 'Lead'}
                    </Link>
                  </td>
                  <td className="p-3 text-sm">{f.lead.project?.name || '—'}</td>
                  <td className="p-3 text-sm">{f.assignedTo?.fullname || '—'}</td>
                  <td className="p-3 text-sm text-[11px]">
                    {formatDateTime(f.dueAt)}
                    {f.reminderSentAt && (
                      <div className="text-[10px] text-emerald-600">Reminder sent</div>
                    )}
                  </td>
                  <td className="p-3 text-sm">
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-muted">
                      {f.status}
                    </span>
                  </td>
                  <td className="p-3 text-right whitespace-nowrap">
                    {f.status === 'PENDING' ? (
                      <>
                        <button
                          onClick={() => complete(f.id)}
                          disabled={busy === f.id}
                          className="px-2 py-1 text-xs border rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                        >
                          Complete
                        </button>
                        <button
                          onClick={() => cancel(f.id)}
                          disabled={busy === f.id}
                          className="ml-1 px-2 py-1 text-xs border rounded hover:bg-muted disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <span className="text-[11px] text-muted-foreground">
                        {f.completedAt ? formatDateTime(f.completedAt) : '—'}
                      </span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {nextCursor && (
        <div className="mt-4 text-center">
          <button
            onClick={() => load(domainId, scope, true, nextCursor)}
            disabled={loading}
            className="px-3 py-2 text-sm rounded border hover:bg-muted disabled:opacity-50"
          >
            Load more
          </button>
        </div>
      )}
    </div>
  )
}
