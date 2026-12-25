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
import type { LeadStatus } from '@prisma/client'
import {
  ArrowRightLeft,
  BadgeCheck,
  CalendarCheck,
  CalendarClock,
  Check,
  Circle,
  Eye,
  FileText,
  Home,
  MessageCircle,
  MessagesSquare,
  Phone,
  Plus,
  StickyNote,
  UserPlus,
  UserRound,
  X,
  type LucideIcon, Copy, Merge } from 'lucide-react'
import { LEAD_STAGE_LABELS, allowedLeadTransitions } from '@/lib/lead-stages'
import { STAGE_CHIP, STAGE_SHORT } from '@/lib/leads-list'
import { dueText, shortDate } from '@/lib/chat-time'
import { cn } from '@/lib/utils'
import {
  LeadCommunications,
  type DeliveryRow,
  type NurtureState,
} from '@/components/dashboard/communications/lead-communications'
import { PaymentPlans } from '@/components/dashboard/leads/payment-plans'
import { LostReasonDialog } from '@/components/dashboard/leads/lost-reason-dialog'
import type { PaymentPlanSummary } from '@/server/payment-plans'
import { BuyerAbroad } from './buyer-abroad'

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
  /** The website's timezone, for dates. */
  timeZone: string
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
  UNIT_HELD: 'Unit put on hold',
  UNIT_SOLD: 'Unit sold',
  DUPLICATE_FOUND: 'Came back as a repeat buyer',
  LEAD_MERGED: 'Merged with a duplicate lead',
  UNIT_MATCH_SENT: 'Sent a unit that fits',
}

const ACTIVITY_ICONS: Record<string, LucideIcon> = {
  LEAD_CREATED: UserPlus,
  STATUS_CHANGED: ArrowRightLeft,
  ASSIGNED: UserRound,
  NOTE_ADDED: StickyNote,
  FOLLOW_UP_CREATED: CalendarClock,
  FOLLOW_UP_COMPLETED: Check,
  FOLLOW_UP_CANCELLED: X,
  PAYMENT_PLAN_CREATED: FileText,
  PAYMENT_PLAN_VIEWED: Eye,
  PAYMENT_PLAN_VISIT_BOOKED: CalendarCheck,
  PAYMENT_PLAN_REVOKED: X,
  UNIT_HELD: Home,
  UNIT_SOLD: BadgeCheck,
  DUPLICATE_FOUND: Copy,
  LEAD_MERGED: Merge,
  UNIT_MATCH_SENT: Home,
}

const stageName = (s: unknown) => (typeof s === 'string' ? (LEAD_STAGE_LABELS[s as keyof typeof LEAD_STAGE_LABELS] ?? s) : '')

/** "Moved from New to Contacted", or the plain label. */
function activityTitle(a: Activity): string {
  if (a.type === 'STATUS_CHANGED' && a.metadata?.toStatus) {
    return a.metadata.fromStatus ? `Moved from ${stageName(a.metadata.fromStatus)} to ${stageName(a.metadata.toStatus)}` : `Moved to ${stageName(a.metadata.toStatus)}`
  }
  return ACTIVITY_LABELS[a.type] ?? a.type.replaceAll('_', ' ').toLowerCase()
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
  timeZone,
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
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({
    title: '',
    description: '',
    dueAt: isoForInput(null),
    assignedToUserId: currentUserId,
  })
  const [askingLost, setAskingLost] = useState(false)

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

  const move = async (to: string, lostReason: string | null = null) => {
    if (to === 'LOST' && !askingLost) return setAskingLost(true)
    setAskingLost(false)
    setBusy('status')
    setError(null)
    const noteText = lostReason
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
      setAdding(false)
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

  const ownerName = members.find((m) => m.userId === assignee)?.fullname ?? null
  const name = customer.name || customer.email || customer.phone || 'Lead'
  const phoneDigits = customer.phone?.replace(/\D/g, '') ?? ''
  const pending = followUps.filter((f) => f.status === 'PENDING').sort((a, b) => +new Date(a.dueAt) - +new Date(b.dueAt))
  const done = followUps.filter((f) => f.status !== 'PENDING')
  const now = new Date()
  const card = 'rounded-xl border bg-card p-5 shadow-xs'
  const button = 'inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-50'

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-6">
      <LostReasonDialog name={name} open={askingLost} onConfirm={(reason) => void move('LOST', reason)} onCancel={() => setAskingLost(false)} />
      {/* Who, where the deal stands, and how to reach them */}
      <header className={card}>
        <div className="flex flex-wrap items-start gap-4">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/10 text-base font-semibold text-primary">
            {name.split(/[\s@]+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('')}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-xl font-semibold tracking-tight">{name}</h1>
              <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset', STAGE_CHIP[status as LeadStatus])}>
                {STAGE_SHORT[status as LeadStatus] ?? status}
              </span>
              <BuyerAbroad phone={customer.phone} />
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {[customer.phone, customer.email].filter(Boolean).join(' · ') || 'No phone or email yet'}
            </p>
            <p className="mt-1 text-xs text-muted-foreground" suppressHydrationWarning>
              {lead.project ? `${lead.project.name} · ` : ''}Lead since {shortDate(lead.createdAt, timeZone)}
              {lead.convertedAt ? ` · Won ${shortDate(lead.convertedAt, timeZone)}` : ''}
              {lead.lostReason ? ` · Lost: ${lead.lostReason}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {customer.phone && (
              <a href={`tel:${customer.phone}`} className={button}>
                <Phone className="size-4" aria-hidden /> Call
              </a>
            )}
            {phoneDigits.length >= 10 && (
              <a href={`https://wa.me/${phoneDigits}`} target="_blank" rel="noopener noreferrer" className={button}>
                <MessageCircle className="size-4" aria-hidden /> WhatsApp
              </a>
            )}
            <Link href={`/conversations/${lead.room.id}`} className={cn(button, 'border-primary bg-primary text-primary-foreground hover:bg-primary/90')}>
              <MessagesSquare className="size-4" aria-hidden /> Open chat
            </Link>
          </div>
        </div>

        <div className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-2">
          <label className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">Stage</span>
            {targets.length > 0 ? (
              <select
                value=""
                onChange={(e) => e.target.value && void move(e.target.value)}
                disabled={busy === 'status'}
                className="h-9 min-w-44 rounded-lg border bg-background px-2.5 text-sm disabled:opacity-50"
              >
                <option value="">Move to…</option>
                {targets.map((to) => (
                  <option key={to} value={to}>
                    {LEAD_STAGE_LABELS[to as keyof typeof LEAD_STAGE_LABELS] ?? to}
                  </option>
                ))}
              </select>
            ) : (
              <span className="font-medium">{LEAD_STAGE_LABELS[status as keyof typeof LEAD_STAGE_LABELS] ?? status}</span>
            )}
          </label>
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">Owner</span>
            {role === 'OWNER' ? (
              <select
                aria-label="Owner"
                value={assignee ?? ''}
                onChange={(e) => assign(e.target.value || null)}
                disabled={busy === 'assign'}
                className="h-9 min-w-44 rounded-lg border bg-background px-2.5 text-sm disabled:opacity-50"
              >
                <option value="">Unassigned</option>
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.fullname}
                    {m.userId === currentUserId ? ' (you)' : ''}
                  </option>
                ))}
              </select>
            ) : assignee === currentUserId ? (
              <button onClick={() => assign(null)} disabled={busy === 'assign'} className={button}>
                You · release
              </button>
            ) : assignee ? (
              <span className="font-medium">{ownerName ?? 'Another agent'}</span>
            ) : (
              <button onClick={() => assign(currentUserId)} disabled={busy === 'assign'} className={button}>
                Assign to me
              </button>
            )}
          </div>
        </div>
        {error && <p className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      </header>

      {/* Follow-ups: what happens next */}
      <section id="follow-ups" className={cn(card, 'scroll-mt-4')}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Follow-ups</h2>
          <button type="button" onClick={() => setAdding((v) => !v)} aria-expanded={adding} className={button}>
            {adding ? 'Cancel' : (
              <>
                <Plus className="size-4" aria-hidden /> Add follow-up
              </>
            )}
          </button>
        </div>

        {adding && (
          <div className="mb-4 grid gap-2 rounded-lg bg-muted/50 p-3 md:grid-cols-2">
            <input
              value={form.title}
              onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
              placeholder="What to do, e.g. Call about Tower B price"
              aria-label="Follow-up title"
              autoFocus
              className="h-9 rounded-lg border bg-background px-3 text-sm md:col-span-2"
            />
            <input
              type="datetime-local"
              aria-label="Due"
              value={form.dueAt}
              onChange={(e) => setForm((p) => ({ ...p, dueAt: e.target.value }))}
              className="h-9 rounded-lg border bg-background px-3 text-sm"
            />
            {role === 'OWNER' ? (
              <select
                aria-label="Assigned to"
                value={form.assignedToUserId}
                onChange={(e) => setForm((p) => ({ ...p, assignedToUserId: e.target.value }))}
                className="h-9 rounded-lg border bg-background px-3 text-sm"
              >
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.fullname}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex h-9 items-center rounded-lg border bg-background px-3 text-sm text-muted-foreground">Assigned to you</div>
            )}
            <textarea
              value={form.description}
              onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
              placeholder="Details (optional)"
              aria-label="Details"
              rows={2}
              className="rounded-lg border bg-background px-3 py-2 text-sm md:col-span-2"
            />
            <div className="md:col-span-2">
              <button
                onClick={createFollowUp}
                disabled={busy === 'followup' || !form.title.trim()}
                className="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {busy === 'followup' ? 'Saving…' : 'Schedule follow-up'}
              </button>
            </div>
          </div>
        )}

        {pending.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing planned. Add a follow-up so this buyer isn&apos;t forgotten.</p>
        ) : (
          <ul className="divide-y">
            {pending.map((f) => {
              const overdue = new Date(f.dueAt) < now
              return (
                <li key={f.id} className="flex flex-wrap items-center gap-3 py-2.5">
                  <CalendarClock className={cn('size-4 shrink-0', overdue ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground')} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{f.title}</p>
                    <p className={cn('text-xs', overdue ? 'font-medium text-rose-700 dark:text-rose-400' : 'text-muted-foreground')} suppressHydrationWarning>
                      {overdue ? 'Overdue · ' : ''}
                      {dueText(f.dueAt, now, timeZone)} · {f.assignedTo?.fullname || 'Unassigned'}
                    </p>
                    {f.description && <p className="mt-0.5 text-xs text-muted-foreground">{f.description}</p>}
                  </div>
                  {canComplete(f) && (
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => completeFollowUp(f.id)}
                        disabled={busy === f.id}
                        className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <Check className="size-3.5" aria-hidden /> Done
                      </button>
                      <button
                        onClick={() => cancelFollowUp(f.id)}
                        disabled={busy === f.id}
                        className="h-8 rounded-lg border px-2.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {done.length > 0 && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
              {done.length} finished or cancelled
            </summary>
            <ul className="mt-2 space-y-1.5">
              {done.map((f) => (
                <li key={f.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Check className="size-3.5" aria-hidden />
                  <span className={cn('flex-1', f.status === 'CANCELLED' && 'line-through')}>{f.title}</span>
                  <span suppressHydrationWarning>{shortDate(f.completedAt ?? f.dueAt, timeZone)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      {/* Notes and everything that happened */}
      <section className={card}>
        <h2 className="mb-3 text-base font-semibold">Activity</h2>
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            aria-label="Internal note"
            placeholder="Add a note for your team. The buyer and the AI never see it."
            className="min-h-[60px] flex-1 rounded-lg border bg-background px-3 py-2 text-sm"
          />
          <button onClick={addNote} disabled={busy === 'note' || !note.trim()} className={cn(button, 'sm:self-stretch')}>
            {busy === 'note' ? 'Saving…' : 'Add note'}
          </button>
        </div>
        {activities.length === 0 ? (
          <p className="text-sm text-muted-foreground">No activity yet.</p>
        ) : (
          <ol className="relative space-y-4 before:absolute before:inset-y-1 before:left-[11px] before:w-px before:bg-border">
            {activities.map((a) => {
              const Icon = ACTIVITY_ICONS[a.type] ?? Circle
              return (
                <li key={a.id} className="relative flex gap-3">
                  <span className={cn('relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full ring-4 ring-card', a.type === 'NOTE_ADDED' ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' : 'bg-muted text-muted-foreground')}>
                    <Icon className="size-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1 pb-0.5">
                    <p className="text-sm">
                      <span className="font-medium">{activityTitle(a)}</span>
                    </p>
                    {a.note && (
                      <p className={cn('mt-1 text-sm', a.type === 'NOTE_ADDED' ? 'whitespace-pre-wrap rounded-lg bg-muted/60 px-3 py-2' : 'text-muted-foreground')}>{a.note}</p>
                    )}
                    <p className="mt-0.5 text-xs text-muted-foreground" suppressHydrationWarning>
                      {a.actor?.fullname || 'System'} · {dueText(a.createdAt, now, timeZone)}
                    </p>
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </section>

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

      <LeadCommunications
        leadId={lead.id}
        deliveries={communications?.deliveries ?? []}
        whatsappActive={Boolean(communications?.whatsapp?.isActive)}
        hasPhone={Boolean(customer.phone)}
        nurture={communications?.nurture ?? null}
      />
    </div>
  )
}
