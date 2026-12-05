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

const STATUS_STYLES: Record<string, string> = {
  NEW: 'bg-gray-100 text-gray-700',
  IN_PROGRESS: 'bg-blue-100 text-blue-700',
  QUALIFIED: 'bg-emerald-100 text-emerald-700',
  CONTACTED: 'bg-amber-100 text-amber-700',
  CLOSED: 'bg-neutral-200 text-neutral-700',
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
    if (res?.ok) setMessage('Qualification saved.')
    else setMessage((res as any)?.error || 'Could not save qualification.')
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
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-xs font-bold text-muted-foreground uppercase">Lead Summary</h3>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${STATUS_STYLES[form.status] || ''}`}>
          {form.status}
        </span>
      </div>

      <div className="space-y-1.5 mb-3">
        {summary.map((item) => (
          <div key={item.label} className="flex justify-between gap-2 text-xs">
            <span className="text-muted-foreground">{item.label}</span>
            <span className="font-medium text-right">{item.value || '—'}</span>
          </div>
        ))}
      </div>

      {canEdit ? (
        <div className="space-y-2 border-t pt-3">
          <div className="grid grid-cols-2 gap-2">
            <LabeledInput
              label="Property / unit type"
              value={form.propertyType}
              onChange={(v) => setForm({ ...form, propertyType: v })}
            />
            <LabeledInput
              label="Budget"
              value={form.budget}
              onChange={(v) => setForm({ ...form, budget: v })}
            />
            <LabeledInput
              label="Purpose"
              value={form.purpose}
              onChange={(v) => setForm({ ...form, purpose: v })}
            />
            <LabeledInput
              label="Timeline"
              value={form.timeline}
              onChange={(v) => setForm({ ...form, timeline: v })}
            />
            <LabeledInput
              label="Contact preference"
              value={form.contactPreference}
              onChange={(v) => setForm({ ...form, contactPreference: v })}
            />
            <div className="flex flex-col gap-1">
              <label className="text-[10px] font-bold text-muted-foreground uppercase">Status</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full dark:bg-black dark:text-white px-2 py-1 rounded border text-xs"
              >
                {STATUSES.map((status) => (
                  <option key={status} value={status}>{status}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[10px] font-bold text-muted-foreground uppercase">Notes</label>
            <textarea
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              rows={2}
              className="w-full px-2 py-1 rounded border text-xs"
              maxLength={2000}
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={save}
              disabled={saving}
              className="px-3 py-1.5 rounded bg-blue-600 text-white text-xs hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save qualification'}
            </button>
            {message && <span className="text-[10px] text-muted-foreground">{message}</span>}
          </div>
          <p className="text-[10px] text-muted-foreground">
            These edits update the structured lead projection only. Original questionnaire
            answers below are never overwritten.
          </p>
        </div>
      ) : (
        <p className="text-[10px] text-muted-foreground border-t pt-3">
          Only owners and agents in this domain can edit the qualification.
        </p>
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
    <div className="flex flex-col gap-1">
      <label className="text-[10px] font-bold text-muted-foreground uppercase">{label}</label>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-2 py-1 rounded border text-xs"
        maxLength={120}
      />
    </div>
  )
}
