'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import {
  onAddLeadNote,
  onAssignLead,
  onChangeLeadStatus,
  onCreateLeadFollowUp,
  onCreateLeadFromRoom,
  onCompleteLeadFollowUp,
  onCancelLeadFollowUp,
  onGetLeadActivity,
} from '@/actions/leads'
import { LEAD_STAGE_LABELS, allowedLeadTransitions } from '@/lib/lead-stages'
import {
  LeadCommunications,
  type DeliveryRow,
  type NurtureState,
} from '@/components/dashboard/communications/lead-communications'
import { PaymentPlans } from '@/components/dashboard/leads/payment-plans'
import type { PaymentPlanSummary } from '@/server/payment-plans'

type FollowUp = {
  id: string
  title: string
  description: string | null
  dueAt: string | Date
  status: string
  completedAt: string | Date | null
  assignedToUserId: string
  assignedTo: { id: string; fullname: string } | null
}

type Activity = {
  id: string
  type: string
  note: string | null
  metadata: any
  createdAt: string | Date
  actor: { id: string; fullname: string } | null
}

type Lead = {
  id: string
  status: string
  assignedToUserId: string | null
  assignedTo: { id: string; fullname: string; email: string | null } | null
  convertedAt: string | Date | null
  lostReason: string | null
  createdAt: string | Date
  project: { id: string; name: string } | null
  room: { id: string; status: string }
  followUps: FollowUp[]
  activities: Activity[]
  stageHistory: Array<{
    id: string
    fromStatus: string | null
    toStatus: string
    note: string | null
    createdAt: string | Date
    changedBy: { id: string; fullname: string } | null
  }>
}

type Props = {
  customer: { id: string; name: string | null; email: string | null; phone: string | null }
  lead: Lead | null
  selectedRoomId: string | null
  role: 'OWNER' | 'AGENT'
  currentUserId: string
  members: Array<{ userId: string; role: string; fullname: string; email: string | null }>
  communications?: {
    deliveries: DeliveryRow[]
    whatsapp: { isActive: boolean } | null
    nurture?: NurtureState
  }
  paymentPlans?: {
    plans: PaymentPlanSummary[]
    projects: Array<{ id: string; name: string; priceFrom: string | null }>
    enabled: boolean
  } | null
}

const ACTIVITY_LABELS: Record<string, string> = {
  LEAD_CREATED: 'Lead captured',
  STATUS_CHANGED: 'Stage changed',
  ASSIGNED: 'Assignment changed',
  NOTE_ADDED: 'Note added',
  FOLLOW_UP_CREATED: 'Follow-up created',
  FOLLOW_UP_COMPLETED: 'Follow-up completed',
  FOLLOW_UP_CANCELLED: 'Follow-up cancelled',
  PAYMENT_PLAN_CREATED: 'Payment plan sent',
  PAYMENT_PLAN_VIEWED: 'Payment plan opened',
  PAYMENT_PLAN_VISIT_BOOKED: 'Visit booked from payment plan',
  PAYMENT_PLAN_REVOKED: 'Payment plan withdrawn',
}

function formatDateTime(value: string | Date | null | undefined) {
  if (!value) return '—'
  const d = new Date(value)
  return isNaN(d.getTime()) ? '—' : d.toLocaleString()
}

function isoForInput(value: string | Date | null | undefined) {
  const d = value ? new Date(value) : new Date(Date.now() + 24 * 60 * 60 * 1000)
  if (isNaN(d.getTime())) return ''
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60 * 1000)
  return local.toISOString().slice(0, 16)
}

export function LeadDetailClient({
  customer,
  lead,
  selectedRoomId,
  role,
  currentUserId,
  members,
  communications,
  paymentPlans,
}: Props) {
  const router = useRouter()
  const [status, setStatus] = useState(lead?.status ?? 'NEW')
  const [assignee, setAssignee] = useState<string | null>(lead?.assignedToUserId ?? null)
  const [followUps, setFollowUps] = useState<FollowUp[]>(lead?.followUps ?? [])
  const [activities, setActivities] = useState<Activity[]>(lead?.activities ?? [])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [form, setForm] = useState({
    title: '',
    description: '',
    dueAt: isoForInput(null),
    assignedToUserId: currentUserId,
  })

  if (!lead) {
    return (
      <div className="p-6">
        <h2 className="text-lg font-bold">Sales pipeline</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          This conversation has not produced a sales lead yet.
        </p>
        {selectedRoomId && (
          <button
            onClick={async () => {
              setCapturing(true)
              setError(null)
              const res = await onCreateLeadFromRoom(selectedRoomId)
              if (!res?.ok) setError((res as any)?.error || 'Could not capture lead.')
              else router.refresh()
              setCapturing(false)
            }}
            disabled={capturing}
            className="mt-4 px-3 py-2 text-sm rounded border bg-foreground text-background disabled:opacity-50"
          >
            {capturing ? 'Capturing…' : 'Capture this conversation as a lead'}
          </button>
        )}
        {error && (
          <p className="mt-3 text-sm text-red-600">
            {error === 'LEAD_CONTACT_REQUIRED'
              ? 'The visitor has not provided an email or phone number yet.'
              : error}
          </p>
        )}
      </div>
    )
  }

  const targets = allowedLeadTransitions(status as any, role)
  const canComplete = (f: FollowUp) => role === 'OWNER' || f.assignedToUserId === currentUserId

  const refreshActivity = async () => {
    const res = await onGetLeadActivity(lead.id, undefined, 100)
    if (res?.ok) setActivities((res.data as any).items ?? [])
  }

  const move = async (to: string) => {
    setBusy('status')
    setError(null)
    let noteText: string | null = null
    let lostReason: string | null = null
    if (to === 'LOST') {
      lostReason = window.prompt('Reason for marking this lead as lost (optional)') || null
      noteText = lostReason
    }
    const res = await onChangeLeadStatus(lead.id, {
      status: to as any,
      note: noteText,
      lostReason,
    })
    if (res?.ok) {
      setStatus(to)
      await refreshActivity()
    } else {
      setError((res as any)?.error || 'Could not change stage.')
    }
    setBusy(null)
  }

  const assign = async (userId: string | null) => {
    setBusy('assign')
    setError(null)
    const res = await onAssignLead(lead.id, { assignedToUserId: userId })
    if (res?.ok) {
      setAssignee(userId)
      await refreshActivity()
    } else {
      setError((res as any)?.error || 'Could not assign lead.')
    }
    setBusy(null)
  }

  const addNote = async () => {
    if (!note.trim()) return
    setBusy('note')
    setError(null)
    const res = await onAddLeadNote(lead.id, note.trim())
    if (res?.ok) {
      setNote('')
      await refreshActivity()
    } else {
      setError((res as any)?.error || 'Could not add note.')
    }
    setBusy(null)
  }

  const createFollowUp = async () => {
    if (!form.title.trim()) return
    setBusy('followup')
    setError(null)
    const res = await onCreateLeadFollowUp(lead.id, {
      title: form.title.trim(),
      description: form.description.trim() || null,
      dueAt: new Date(form.dueAt),
      assignedToUserId: form.assignedToUserId,
    })
    if (res?.ok) {
      setFollowUps((prev) => [...prev, res.data as any])
      setForm((prev) => ({ ...prev, title: '', description: '', dueAt: isoForInput(null) }))
      await refreshActivity()
    } else {
      setError((res as any)?.error || 'Could not create follow-up.')
    }
    setBusy(null)
  }

  const completeFollowUp = async (id: string) => {
    setBusy(id)
    setError(null)
    const res = await onCompleteLeadFollowUp(id)
    if (res?.ok) {
      setFollowUps((prev) =>
        prev.map((f) => (f.id === id ? { ...f, status: 'COMPLETED', completedAt: new Date() } : f))
      )
      await refreshActivity()
    } else {
      setError((res as any)?.error || 'Could not complete follow-up.')
    }
    setBusy(null)
  }

  const cancelFollowUp = async (id: string) => {
    setBusy(id)
    setError(null)
    const res = await onCancelLeadFollowUp(id)
    if (res?.ok) {
      setFollowUps((prev) => prev.map((f) => (f.id === id ? { ...f, status: 'CANCELLED' } : f)))
      await refreshActivity()
    } else {
      setError((res as any)?.error || 'Could not cancel follow-up.')
    }
    setBusy(null)
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">{customer.name || customer.email || 'Lead'}</h1>
          <p className="text-sm text-muted-foreground">
            {customer.email || '—'} · {customer.phone || '—'}
          </p>
        </div>
        <Link
          href={`/conversations/${lead.room.id}`}
          className="px-3 py-2 text-sm rounded border hover:bg-muted"
        >
          Open conversation
        </Link>
      </div>

      {error && (
        <div className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded border p-4">
          <h2 className="text-xs font-bold uppercase text-muted-foreground mb-3">Overview</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Current stage</dt>
              <dd className="font-medium">{LEAD_STAGE_LABELS[status as keyof typeof LEAD_STAGE_LABELS] ?? status}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Project</dt>
              <dd className="font-medium">{lead.project?.name || '—'}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Sales owner</dt>
              <dd className="font-medium">
                {members.find((m) => m.userId === assignee)?.fullname ||
                  (assignee === currentUserId ? 'You' : assignee ? 'Assigned' : 'Unassigned')}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Captured</dt>
              <dd>{formatDateTime(lead.createdAt)}</dd>
            </div>
            {lead.convertedAt && (
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Converted</dt>
                <dd>{formatDateTime(lead.convertedAt)}</dd>
              </div>
            )}
            {lead.lostReason && (
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Lost reason</dt>
                <dd>{lead.lostReason}</dd>
              </div>
            )}
          </dl>

          {targets.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {targets.map((to) => (
                <button
                  key={to}
                  onClick={() => move(to)}
                  disabled={busy === 'status'}
                  className={`px-2.5 py-1.5 text-xs rounded border disabled:opacity-50 ${
                    to === 'LOST'
                      ? 'bg-red-50 text-red-700 hover:bg-red-100'
                      : to === 'CONVERTED'
                        ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                        : 'hover:bg-muted'
                  }`}
                >
                  Move to {LEAD_STAGE_LABELS[to as keyof typeof LEAD_STAGE_LABELS] ?? to}
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="rounded border p-4">
          <h2 className="text-xs font-bold uppercase text-muted-foreground mb-3">
            Assignment
          </h2>
          {role === 'OWNER' ? (
            <select
              value={assignee ?? ''}
              onChange={(e) => assign(e.target.value || null)}
              disabled={busy === 'assign'}
              className="w-full rounded border bg-background px-3 py-2 text-sm disabled:opacity-50"
            >
              <option value="">Unassigned</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.fullname} ({m.role})
                </option>
              ))}
            </select>
          ) : (
            <div className="flex items-center gap-2">
              {assignee === currentUserId ? (
                <button
                  onClick={() => assign(null)}
                  disabled={busy === 'assign'}
                  className="px-3 py-2 text-sm rounded border hover:bg-muted disabled:opacity-50"
                >
                  Release my assignment
                </button>
              ) : (
                <button
                  onClick={() => assign(currentUserId)}
                  disabled={busy === 'assign' || Boolean(assignee)}
                  className="px-3 py-2 text-sm rounded border hover:bg-muted disabled:opacity-50"
                >
                  Assign to me
                </button>
              )}
              {assignee && assignee !== currentUserId && (
                <span className="text-xs text-muted-foreground">
                  Owned by another agent
                </span>
              )}
            </div>
          )}
          <p className="mt-2 text-[11px] text-muted-foreground">
            Sales ownership is separate from live conversation ownership; use the conversation page
            for takeover and handoff.
          </p>
        </section>
      </div>

      <LeadCommunications
        leadId={lead.id}
        deliveries={communications?.deliveries ?? []}
        whatsappActive={Boolean(communications?.whatsapp?.isActive)}
        hasPhone={Boolean(customer.phone)}
        nurture={communications?.nurture ?? null}
      />

      {paymentPlans && (
        <PaymentPlans
          leadId={lead.id}
          customer={customer}
          initialPlans={paymentPlans.plans}
          projects={paymentPlans.projects}
          defaultProjectId={lead.project?.id ?? null}
          enabled={paymentPlans.enabled}
        />
      )}

      <section id="follow-ups" className="scroll-mt-4 rounded border p-4">
        <h2 className="text-xs font-bold uppercase text-muted-foreground mb-3">Follow-ups</h2>

        <div className="grid gap-2 md:grid-cols-2 mb-4">
          <input
            value={form.title}
            onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
            placeholder="Task title (e.g. Call customer)"
            className="rounded border bg-background px-3 py-2 text-sm md:col-span-2"
          />
          <input
            type="datetime-local"
            value={form.dueAt}
            onChange={(e) => setForm((p) => ({ ...p, dueAt: e.target.value }))}
            className="rounded border bg-background px-3 py-2 text-sm"
          />
          {role === 'OWNER' ? (
            <select
              value={form.assignedToUserId}
              onChange={(e) => setForm((p) => ({ ...p, assignedToUserId: e.target.value }))}
              className="rounded border bg-background px-3 py-2 text-sm"
            >
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.fullname}
                </option>
              ))}
            </select>
          ) : (
            <div className="rounded border bg-muted/40 px-3 py-2 text-xs text-muted-foreground flex items-center">
              Assigned to you
            </div>
          )}
          <textarea
            value={form.description}
            onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
            placeholder="Optional description"
            rows={2}
            className="rounded border bg-background px-3 py-2 text-sm md:col-span-2"
          />
          <button
            onClick={createFollowUp}
            disabled={busy === 'followup' || !form.title.trim()}
            className="rounded border bg-foreground px-3 py-2 text-sm text-background disabled:opacity-50 md:col-span-2"
          >
            {busy === 'followup' ? 'Saving…' : 'Schedule follow-up'}
          </button>
        </div>

        <ul className="space-y-2">
          {followUps.length === 0 ? (
            <li className="text-sm text-muted-foreground">No follow-ups scheduled.</li>
          ) : (
            followUps.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2">
                <div>
                  <div className="text-sm font-medium">{f.title}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {formatDateTime(f.dueAt)} · {f.assignedTo?.fullname || 'Unassigned'} · {f.status}
                  </div>
                  {f.description && (
                    <div className="text-[11px] text-muted-foreground">{f.description}</div>
                  )}
                </div>
                {f.status === 'PENDING' && canComplete(f) && (
                  <div className="flex gap-1">
                    <button
                      onClick={() => completeFollowUp(f.id)}
                      disabled={busy === f.id}
                      className="px-2 py-1 text-xs border rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                    >
                      Complete
                    </button>
                    <button
                      onClick={() => cancelFollowUp(f.id)}
                      disabled={busy === f.id}
                      className="px-2 py-1 text-xs border rounded hover:bg-muted disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </li>
            ))
          )}
        </ul>
      </section>

      <section className="rounded border p-4">
        <h2 className="text-xs font-bold uppercase text-muted-foreground mb-3">Internal note</h2>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="Visible to your team only — never sent to the visitor or AI."
          className="w-full rounded border bg-background px-3 py-2 text-sm"
        />
        <button
          onClick={addNote}
          disabled={busy === 'note' || !note.trim()}
          className="mt-2 rounded border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
        >
          {busy === 'note' ? 'Saving…' : 'Add note'}
        </button>
      </section>

      <section className="rounded border p-4">
        <h2 className="text-xs font-bold uppercase text-muted-foreground mb-3">
          Sales activity
        </h2>
        <ul className="space-y-3">
          {activities.length === 0 ? (
            <li className="text-sm text-muted-foreground">No activity yet.</li>
          ) : (
            activities.map((a) => (
              <li key={a.id} className="flex items-start gap-3">
                <div className="mt-1 h-2 w-2 rounded-full bg-foreground/60" />
                <div>
                  <div className="text-sm font-medium">{ACTIVITY_LABELS[a.type] ?? a.type}</div>
                  {a.note && <div className="text-sm text-muted-foreground">{a.note}</div>}
                  {a.type === 'STATUS_CHANGED' && a.metadata && (
                    <div className="text-[11px] text-muted-foreground">
                      {a.metadata.fromStatus} → {a.metadata.toStatus}
                    </div>
                  )}
                  <div className="text-[11px] text-muted-foreground">
                    {a.actor?.fullname || 'System'} · {formatDateTime(a.createdAt)}
                  </div>
                </div>
              </li>
            ))
          )}
        </ul>
      </section>
    </div>
  )
}
