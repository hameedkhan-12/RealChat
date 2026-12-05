'use client'

import { onGetFlowSteps, onUpsertFlowStep, onDeleteFlowStep } from '@/actions/settings'
import {
  FlowStepTypeSchema,
  FlowStepMapsToSchema,
  FlowStepQualificationFieldSchema,
} from '@/lib/validation'
import React, { useEffect, useState } from 'react'
import { z } from 'zod'

type FlowStepType = z.infer<typeof FlowStepTypeSchema>
type FlowStepMapsTo = z.infer<typeof FlowStepMapsToSchema>
type FlowStepQualificationField = z.infer<typeof FlowStepQualificationFieldSchema>

const QUALIFICATION_LABELS: Record<string, string> = {
  NONE: 'None',
  PROJECT: 'Interested project',
  PROPERTY_TYPE: 'Property / unit type',
  BUDGET: 'Budget',
  PURPOSE: 'Purpose (buy/rent/invest)',
  TIMELINE: 'Timeline',
  CONTACT_PREFERENCE: 'Contact preference',
}

const TYPE_LABELS: Record<string, string> = {
  CHOICE: 'Choice',
  MULTI_CHOICE: 'Multi Choice',
  TEXT: 'Text',
  NUMBER: 'Number',
  EMAIL: 'Email',
  PHONE: 'Phone',
}

const MAPS_TO_LABELS: Record<string, string> = {
  NONE: 'None',
  NAME: 'Name',
  EMAIL: 'Email',
  PHONE: 'Phone',
}

type Option = { label: string; value: string }

type Props = {
  domainId: string
}

export function FlowBuilderForm({ domainId }: Props) {
  const [steps, setSteps] = useState<any[]>([])
  const [editing, setEditing] = useState<any>(null)
  const [form, setForm] = useState<{
    key: string
    type: FlowStepType
    prompt: string
    options: Option[]
    position: number
    required: boolean
    mapsTo: FlowStepMapsTo
    qualificationField: FlowStepQualificationField
    isActive: boolean
  }>({
    key: '',
    type: 'CHOICE',
    prompt: '',
    options: [],
    position: 1,
    required: true,
    mapsTo: 'NONE',
    qualificationField: 'NONE',
    isActive: true,
  })

  useEffect(() => {
    if (!domainId) return
    let cancelled = false
    onGetFlowSteps(domainId)
      .then((res) => {
        if (!cancelled && res?.ok) setSteps((res.data as any).steps || [])
      })
    return () => {
      cancelled = true
    }
  }, [domainId])

  const onAdd = () =>
    setForm({
      key: '',
      type: 'CHOICE',
      prompt: '',
      options: [],
      position: 1,
      required: true,
      mapsTo: 'NONE',
      qualificationField: 'NONE',
      isActive: true,
    })

  const onEdit = (step: any) => {
    const options: Option[] = Array.isArray(step.options)
      ? (step.options as any[]).map((o: any) => ({ label: o.label ?? '', value: o.value ?? '' }))
      : []
    setForm({
      key: step.key,
      type: step.type,
      prompt: step.prompt,
      options,
      position: step.position,
      required: step.required,
      mapsTo: step.mapsTo,
      qualificationField: step.qualificationField ?? 'NONE',
      isActive: step.isActive,
    })
    setEditing(step)
  }

  const addOption = () => {
    setForm({ ...form, options: [...form.options, { label: '', value: '' }] })
  }

  const removeOption = (index: number) => {
    setForm({ ...form, options: form.options.filter((_, i) => i !== index) })
  }

  const updateOptionLabel = (index: number, value: string) => {
    const next = [...form.options]
    next[index].label = value
    setForm({ ...form, options: next })
  }

  const updateOptionValue = (index: number, value: string) => {
    const next = [...form.options]
    next[index].value = value
    setForm({ ...form, options: next })
  }

  const onSave = async () => {
    const options = form.options.filter((o) => o.label.trim() || o.value.trim())
    const res = await onUpsertFlowStep(domainId, editing?.id || null, {
      position: form.position,
      key: form.key,
      type: form.type,
      prompt: form.prompt,
      options,
      required: form.required,
      mapsTo: form.mapsTo,
      qualificationField: form.qualificationField,
      isActive: form.isActive,
    })
    if (res?.ok) {
      setEditing(null)
      setForm({
        key: '',
        type: 'CHOICE',
        prompt: '',
        options: [],
        position: 1,
        required: true,
        mapsTo: 'NONE',
        qualificationField: 'NONE',
        isActive: true,
      })
      onGetFlowSteps(domainId).then((r) => {
        if (r?.ok) setSteps((r.data as any).steps || [])
      })
    }
  }

  const onDelete = async (id: string) => {
    if (!confirm('Delete this flow step?')) return
    const res = await onDeleteFlowStep(domainId, id)
    if (res?.ok) {
      setSteps((prev) => prev.filter((s) => s.id !== id))
    }
  }

  const showOptions = form.type === 'CHOICE' || form.type === 'MULTI_CHOICE'

  if (!domainId) {
    return (
      <div className="p-6 text-center text-muted-foreground">
        <h2 className="text-lg font-medium mb-2">Select a domain</h2>
        <p className="text-sm">Open a domain from the sidebar to manage its flow.</p>
      </div>
    )
  }

  return (
    <>
      <div className="p-6">
        <div className="mb-6">
          <h1 className="text-xl font-bold">Flow Builder</h1>
          <p className="text-sm text-muted-foreground">Build your chatbot conversation flow</p>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Steps list */}
          <div className="lg:col-span-2">
            <h2 className="text-sm font-bold mb-4">Flow Steps</h2>
            <div className="space-y-2">
              {steps.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-4">No flow steps yet. Add one below.</p>
              ) : (
                steps.map((s: any) => (
                  <div key={s.id} className="flex items-center justify-between p-3 rounded-lg border">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-[10px] font-bold uppercase text-muted-foreground">
                          #{s.position}
                        </span>
                        <span className="text-xs font-medium">{TYPE_LABELS[s.type] || s.type}</span>
                        {s.mapsTo !== 'NONE' && (
                          <span className="text-[10px] text-blue-600 bg-blue-50/50 px-2 py-0.5 rounded">
                            maps to {s.mapsTo}
                          </span>
                        )}
                        {s.qualificationField && s.qualificationField !== 'NONE' && (
                          <span className="text-[10px] text-emerald-600 bg-emerald-50/50 px-2 py-0.5 rounded">
                            {QUALIFICATION_LABELS[s.qualificationField] || s.qualificationField}
                          </span>
                        )}
                      </div>
                      <div className="text-sm font-medium truncate">{s.prompt}</div>
                      <div className="text-[10px] text-muted-foreground">{s.key}</div>
                    </div>
                    <div className="flex gap-1">
                      <button
                        onClick={() => onEdit(s)}
                        className="p-2 text-xs text-blue-600 hover:bg-blue-50 rounded"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => onDelete(s.id)}
                        className="p-2 text-xs text-red-600 hover:bg-red-50 rounded"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
          {/* Editor */}
          <div className="lg:col-span-1">
            <h2 className="text-sm font-bold mb-4">{editing ? 'Edit Step' : 'Add Step'}</h2>
            <div className="p-4 rounded-xl border bg-muted/50 space-y-4">
              <div className="flex flex-col gap-2">
                <label className="text-xs font-bold text-muted-foreground">Key (slug)</label>
                <input
                  value={form.key}
                  onChange={(e) => setForm({ ...form, key: e.target.value })}
                  className="w-full px-2 py-1 rounded border text-sm"
                />
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-xs font-bold text-muted-foreground">Type</label>
                <select
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value as FlowStepType })}
                  className="w-full px-2 py-1 dark:bg-black dark:text-white rounded border text-sm"
                >
                  {['CHOICE', 'MULTI_CHOICE', 'TEXT', 'NUMBER', 'EMAIL', 'PHONE'].map((t) => (
                    <option key={t} value={t}>{TYPE_LABELS[t]}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-xs font-bold text-muted-foreground">Prompt</label>
                <textarea
                  value={form.prompt}
                  onChange={(e) => setForm({ ...form, prompt: e.target.value })}
                  rows={2}
                  className="w-full px-2 py-1 rounded border text-sm"
                />
              </div>
              {showOptions && (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-muted-foreground">Options</label>
                    <button
                      type="button"
                      onClick={addOption}
                      className="px-2 py-1 text-xs rounded border hover:bg-muted"
                    >
                      Add option
                    </button>
                  </div>
                  <div className="space-y-2">
                    {form.options.map((opt, i) => (
                      <div key={i} className="flex gap-2">
                        <input
                          placeholder="Label"
                          value={opt.label}
                          onChange={(e) => updateOptionLabel(i, e.target.value)}
                          className="flex-1 px-2 py-1 rounded border text-sm"
                        />
                        <input
                          placeholder="Value"
                          value={opt.value}
                          onChange={(e) => updateOptionValue(i, e.target.value)}
                          className="flex-1 px-2 py-1 rounded border text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => removeOption(i)}
                          className="px-2 py-1 rounded border text-red-600 hover:bg-red-50"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    {form.options.length === 0 && (
                      <p className="text-[10px] text-muted-foreground">No options yet. Click “Add option”.</p>
                    )}
                  </div>
                </div>
              )}
              <div className="flex flex-col gap-2">
                <label className="text-xs font-bold text-muted-foreground">Maps To</label>
                <select
                  value={form.mapsTo}
                  onChange={(e) => setForm({ ...form, mapsTo: e.target.value as FlowStepMapsTo })}
                  className="w-full dark:bg-black dark:text-white px-2 py-1 rounded border text-sm"
                >
                  {['NONE', 'NAME', 'EMAIL', 'PHONE'].map((m) => (
                    <option key={m} value={m}>{MAPS_TO_LABELS[m]}</option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-xs font-bold text-muted-foreground">Qualification Field</label>
                <select
                  value={form.qualificationField}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      qualificationField: e.target.value as FlowStepQualificationField,
                    })
                  }
                  className="w-full dark:bg-black dark:text-white px-2 py-1 rounded border text-sm"
                >
                  {Object.entries(QUALIFICATION_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
                {form.qualificationField === 'PROJECT' && (
                  <p className="text-[10px] text-muted-foreground">
                    Options come from active, public projects in this domain. Archived and
                    draft projects are never shown.
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-bold text-muted-foreground">Required</label>
                <input
                  type="checkbox"
                  checked={form.required}
                  onChange={(e) => setForm({ ...form, required: e.target.checked })}
                  className="rounded border text-blue-600"
                />
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-bold text-muted-foreground">Active</label>
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                  className="rounded border text-blue-600"
                />
              </div>
              <div className="flex gap-2 pt-4">
                <button
                  onClick={onSave}
                  disabled={!form.key || !form.prompt}
                  className="px-4 py-2 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {editing ? 'Update' : 'Add'}
                </button>
                {editing && (
                  <button
                    onClick={() => setEditing(null)}
                    className="px-4 py-2 rounded border hover:bg-muted"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
