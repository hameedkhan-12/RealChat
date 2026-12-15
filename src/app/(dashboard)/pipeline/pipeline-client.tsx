'use client'

import Link from 'next/link'
import { useCallback, useState } from 'react'
import { onGetLeadPipeline, onListLeads, onChangeLeadStatus } from '@/actions/leads'
import {
  LEAD_STAGE_TRANSITIONS,
  OWNER_REOPEN_TARGETS,
  isTerminalLeadStatus,
} from '@/lib/lead-stages'

type LeadCard = {
  id: string
  status: string
  statusLabel: string
  assignedToUserId: string | null
  assignedTo: { id: string; fullname: string } | null
  customer: { id: string; name: string | null; email: string | null; phone: string | null }
  project: { id: string; name: string } | null
  qualificationStatus: string | null
  budget: string | null
  conversationId: string | null
  conversationStatus: string | null
  lastActivityAt: string | Date | null
  nextFollowUp: { id: string; title: string; dueAt: string | Date; status: string } | null
  createdAt: string | Date
}

type Stage = {
  status: string
  label: string
  count: number
  leads: LeadCard[]
  limited: boolean
}

type Props = {
  domainId: string
  initial: { stages: Stage[]; total: number; role: 'OWNER' | 'AGENT' }
}

function stageCursor(stage: Stage): string | null {
  if (!stage.limited || stage.leads.length === 0) return null
  const last = stage.leads[stage.leads.length - 1]
  return `${new Date(last.createdAt).toISOString()}|${last.id}`
}

function allowedTargets(status: string, role: 'OWNER' | 'AGENT'): string[] {
  const from = status as keyof typeof LEAD_STAGE_TRANSITIONS
  const normal = [...(LEAD_STAGE_TRANSITIONS[from] ?? [])]
  if (isTerminalLeadStatus(from) && role === 'OWNER') {
    normal.push(...OWNER_REOPEN_TARGETS)
  }
  return Array.from(new Set(normal))
}

function formatDate(value: string | Date | null | undefined) {
  if (!value) return '—'
  const d = new Date(value)
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString()
}

export function PipelineClient({ domainId, initial }: Props) {
  const [stages, setStages] = useState<Stage[]>(initial.stages ?? [])
  const [total, setTotal] = useState(initial.total)
  const [role, setRole] = useState(initial.role)
  const [loading, setLoading] = useState(false)
  const [busyLead, setBusyLead] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    async (id: string) => {
      if (!id) return
      setLoading(true)
      setError(null)
      const res = await onGetLeadPipeline(id)
      if (res?.ok) {
        const data = res.data as any
        setStages(data.stages ?? [])
        setTotal(data.total ?? 0)
        setRole(data.role ?? 'AGENT')
      } else {
        setError((res as any)?.error || 'Could not load pipeline.')
      }
      setLoading(false)
    },
    []
  )

  const move = async (lead: LeadCard, status: string) => {
    setBusyLead(lead.id)
    setError(null)
    const res = await onChangeLeadStatus(lead.id, { status: status as any })
    if (!res?.ok) setError((res as any)?.error || 'Could not move lead.')
    await load(domainId)
    setBusyLead(null)
  }

  const loadMore = async (stage: Stage) => {
    const cursor = stageCursor(stage)
    if (!cursor) return
    setLoading(true)
    const res = await onListLeads(domainId, { status: stage.status as any }, cursor, 20)
    if (res?.ok) {
      const data = res.data as any
      setStages((prev) =>
        prev.map((s) =>
          s.status === stage.status
            ? {
                ...s,
                leads: [...s.leads, ...(data.items ?? [])],
                limited: Boolean(data.nextCursor),
              }
            : s
        )
      )
    }
    setLoading(false)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">{total.toLocaleString('en-US')}</span> lead{total === 1 ? '' : 's'} in the pipeline
        </p>
        <button
          onClick={() => load(domainId)}
          disabled={loading}
          className="inline-flex h-9 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium shadow-xs transition-colors hover:bg-accent disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="mb-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      {stages.length === 0 ? (
        <div className="rounded border border-dashed p-10 text-center text-sm text-muted-foreground">
          No captured leads yet. Leads appear here once a visitor provides contact information.
        </div>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-4">
          {stages.map((stage) => (
            <div key={stage.status} className="w-72 shrink-0 rounded-xl border bg-muted/40">
              <div className="flex items-center justify-between px-3 py-2 border-b">
                <span className="text-xs font-bold uppercase tracking-wide">{stage.label}</span>
                <span className="text-xs rounded-full bg-background border px-2 py-0.5">
                  {stage.count}
                </span>
              </div>
              <div className="p-2 space-y-2 min-h-24">
                {stage.leads.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground px-1 py-3">No leads</p>
                ) : (
                  stage.leads.map((lead) => {
                    const targets = allowedTargets(lead.status, role)
                    return (
                      <div key={lead.id} className="rounded-lg border bg-card p-3 shadow-xs transition-shadow hover:shadow-sm">
                        <Link
                          href={`/leads/${lead.customer.id}`}
                          className="text-sm font-semibold hover:underline"
                        >
                          {lead.customer.name || lead.customer.email || 'Unnamed lead'}
                        </Link>
                        <div className="mt-1 text-[11px] text-muted-foreground space-y-0.5">
                          <div>Project: {lead.project?.name || '—'}</div>
                          <div>Budget: {lead.budget || '—'}</div>
                          <div>Agent: {lead.assignedTo?.fullname || 'Unassigned'}</div>
                          <div>Last activity: {formatDate(lead.lastActivityAt)}</div>
                          <div>
                            Next follow-up:{' '}
                            {lead.nextFollowUp
                              ? `${lead.nextFollowUp.title} (${formatDate(lead.nextFollowUp.dueAt)})`
                              : '—'}
                          </div>
                        </div>
                        {targets.length > 0 && (
                          <select
                            value=""
                            disabled={busyLead === lead.id}
                            onChange={(e) => e.target.value && move(lead, e.target.value)}
                            className="mt-2 w-full rounded border bg-background px-2 py-1 text-xs disabled:opacity-50"
                          >
                            <option value="">Move to…</option>
                            {targets.map((t) => (
                              <option key={t} value={t}>
                                {t.replaceAll('_', ' ')}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )
                  })
                )}
                {stage.limited && (
                  <button
                    onClick={() => loadMore(stage)}
                    disabled={loading}
                    className="w-full rounded border bg-background px-2 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                  >
                    Load more
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
