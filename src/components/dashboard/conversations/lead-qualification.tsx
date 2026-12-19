'use client'

import { useState } from 'react'
import { onUpdateLeadQualification } from '@/actions/conversation'

export type QualificationView = {
  id: string
  propertyType: string | null
  budget: string | null
  purpose: string | null
  timeline: string | null
  contactPreference: string | null
  status: string
  notes: string | null
  updatedAt: Date | string
} | null

type ProjectView = {
  id: string
  name: string
  type: string
  status: string
} | null

type Props = {
  roomId: string
  project: ProjectView
  qualification: QualificationView
  canEdit: boolean
}

const STATUSES = ['NEW', 'IN_PROGRESS', 'QUALIFIED', 'CONTACTED', 'CLOSED']

const STATUS_LABELS: Record<string, string> = {
  NEW: 'Not reviewed',
  IN_PROGRESS: 'In progress',
  QUALIFIED: 'Qualified',
  CONTACTED: 'Contacted',
  CLOSED: 'Closed',
}

export function LeadQualification({ roomId, project, qualification, canEdit }: Props) {
  const [form, setForm] = useState({
    propertyType: qualification?.propertyType ?? '',
    budget: qualification?.budget ?? '',
    purpose: qualification?.purpose ?? '',
    timeline: qualification?.timeline ?? '',
    contactPreference: qualification?.contactPreference ?? '',
    status: qualification?.status ?? 'NEW',
    notes: qualification?.notes ?? '',
  })
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const save = async () => {
    if (!canEdit || saving) return
    setSaving(true)
    setMessage(null)
    const res = await onUpdateLeadQualification(roomId, {
      propertyType: form.propertyType || null,
      budget: form.budget || null,
      purpose: form.purpose || null,
      timeline: form.timeline || null,
      contactPreference: form.contactPreference || null,
      status: form.status as any,
      notes: form.notes || null,
    })
    if (res?.ok) {
      setMessage('Saved.')
      setEditing(false)
    } else setMessage((res as any)?.error || 'Could not save qualification.')
    setSaving(false)
  }

  const summary: Array<{ label: string; value: string | null }> = [
    { label: 'Interested project', value: project?.name ?? null },
    { label: 'Property / unit type', value: form.propertyType || null },
    { label: 'Budget', value: form.budget || null },
    { label: 'Purpose', value: form.purpose || null },
    { label: 'Timeline', value: form.timeline || null },
    { label: 'Contact preference', value: form.contactPreference || null },
  ]

  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground">Buyer requirements</h3>
        {canEdit && (
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            aria-expanded={editing}
            className="text-xs font-medium text-primary hover:underline"
          >
            {editing ? 'Cancel' : 'Edit'}
          </button>
        )}
      </div>

      {!editing ? (
        <dl className="space-y-1.5">
          {summary.map((item) => (
            <div key={item.label} className="flex justify-between gap-3 text-xs">
              <dt className="text-muted-foreground">{item.label}</dt>
              <dd className={item.value ? 'text-right font-medium' : 'text-right text-muted-foreground/60'}>{item.value || 'Not given'}</dd>
            </div>
          ))}
          {form.notes && <p className="rounded-md bg-muted/60 p-2 text-xs text-muted-foreground">{form.notes}</p>}
          {message && <p className="text-[11px] text-emerald-700 dark:text-emerald-400">{message}</p>}
        </dl>
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <LabeledInput label="Property / unit type" value={form.propertyType} onChange={(v) => setForm({ ...form, propertyType: v })} />
            <LabeledInput label="Budget" value={form.budget} onChange={(v) => setForm({ ...form, budget: v })} />
            <LabeledInput label="Purpose" value={form.purpose} onChange={(v) => setForm({ ...form, purpose: v })} />
            <LabeledInput label="Timeline" value={form.timeline} onChange={(v) => setForm({ ...form, timeline: v })} />
            <LabeledInput label="Contact preference" value={form.contactPreference} onChange={(v) => setForm({ ...form, contactPreference: v })} />
            <div className="flex flex-col gap-1">
              <label className="text-[11px] text-muted-foreground" htmlFor={`q-status-${roomId}`}>Review</label>
              <select
                id={`q-status-${roomId}`}
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="h-8 w-full rounded-md border bg-background px-2 text-xs"
              >
                {STATUSES.map((status) => (
                  <option key={status} value={status}>{STATUS_LABELS[status] ?? status}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] text-muted-foreground" htmlFor={`q-notes-${roomId}`}>Notes</label>
            <textarea
              id={`q-notes-${roomId}`}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              rows={2}
              className="w-full rounded-md border bg-background px-2 py-1 text-xs"
              maxLength={2000}
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="h-8 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            {message && <span className="text-[11px] text-muted-foreground">{message}</span>}
          </div>
          <p className="text-[11px] text-muted-foreground">The buyer&apos;s original questionnaire answers are kept as they were.</p>
        </div>
      )}
    </div>
  )
}

function LabeledInput({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-full rounded-md border bg-background px-2 text-xs"
        maxLength={120}
      />
    </label>
  )
}
