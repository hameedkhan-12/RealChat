'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import {
  onArchiveRealEstateProject,
  onCreateRealEstateProject,
  onGetRealEstateProjects,
  onRestoreRealEstateProject,
  onUpdateRealEstateProject,
  onImportRealEstateProjects,
} from '@/actions/projects'
import { CsvImport } from '@/components/imports/csv-import'

const PROJECTS_TEMPLATE = [
  'name,type,status,city,location,price_from,currency,description,aliases',
  'Skyline Heights,residential,active,Lahore,DHA Phase 6,2.5 crore,PKR,"2 and 3 bed apartments, possession 2027",Skyline|سکائی لائن',
  'Business Bay Tower,commercial,active,Karachi,Clifton Block 4,1.2 crore,PKR,Shops and offices on Main Boulevard,',
].join('\n')

type Project = {
  id: string
  name: string
  slug: string
  type: string
  status: string
  isPublic: boolean
  city: string | null
  location: string | null
  description: string | null
  priceFrom: string | null
  currency: string | null
  aliases: string[]
  _count?: { knowledgeItems: number; chatRooms: number }
  units?: { total: number; available: number; availableFrom: number | null }
}

type Props = {
  domainId: string
  canManage: boolean
  initialProjects: Project[]
}

const TYPES = ['RESIDENTIAL', 'COMMERCIAL', 'MIXED_USE', 'LAND']
const STATUSES = ['DRAFT', 'ACTIVE', 'ARCHIVED']

type FormState = {
  name: string
  slug: string
  type: string
  status: string
  isPublic: boolean
  city: string
  location: string
  description: string
  priceFrom: string
  currency: string
  aliases: string
}

const EMPTY: FormState = {
  name: '',
  slug: '',
  type: 'RESIDENTIAL',
  status: 'DRAFT',
  isPublic: true,
  city: '',
  location: '',
  description: '',
  priceFrom: '',
  currency: '',
  aliases: '',
}

const STATUS_STYLES: Record<string, string> = {
  ACTIVE: 'text-emerald-600 bg-emerald-50',
  DRAFT: 'text-amber-600 bg-amber-50',
  ARCHIVED: 'text-gray-500 bg-gray-100',
}

export function ProjectsClient({ domainId, canManage, initialProjects }: Props) {
  const [projects, setProjects] = useState<Project[]>(initialProjects)
  const [editing, setEditing] = useState<Project | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const refresh = async () => {
    const res = await onGetRealEstateProjects(domainId)
    if (res?.ok) setProjects(((res.data as any).projects || []) as Project[])
  }

  const startCreate = () => {
    setEditing(null)
    setForm(EMPTY)
    setMessage(null)
  }

  const startEdit = (project: Project) => {
    setEditing(project)
    setForm({
      name: project.name,
      slug: project.slug,
      type: project.type,
      status: project.status,
      isPublic: project.isPublic,
      city: project.city ?? '',
      location: project.location ?? '',
      description: project.description ?? '',
      priceFrom: project.priceFrom ?? '',
      currency: project.currency ?? '',
      aliases: project.aliases.join(', '),
    })
    setMessage(null)
  }

  const save = async () => {
    if (!canManage || saving) return
    setSaving(true)
    setMessage(null)
    const input = {
      name: form.name,
      slug: form.slug || undefined,
      type: form.type as any,
      status: form.status as any,
      isPublic: form.isPublic,
      city: form.city || null,
      location: form.location || null,
      description: form.description || null,
      priceFrom: form.priceFrom || null,
      currency: form.currency || null,
      aliases: form.aliases
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean),
    }
    const res = editing
      ? await onUpdateRealEstateProject(domainId, editing.id, input)
      : await onCreateRealEstateProject(domainId, input)
    if (res?.ok) {
      setForm(EMPTY)
      setEditing(null)
      await refresh()
      setMessage('Project saved.')
    } else {
      setMessage((res as any)?.error || 'Could not save project.')
    }
    setSaving(false)
  }

  const archive = async (project: Project) => {
    if (!canManage) return
    if (!confirm(`Archive "${project.name}"? It will no longer be offered in the widget.`)) return
    const res = await onArchiveRealEstateProject(domainId, project.id)
    if (res?.ok) {
      await refresh()
      setMessage('Project archived.')
    } else {
      setMessage((res as any)?.error || 'Could not archive project.')
    }
  }

  const restore = async (project: Project) => {
    if (!canManage) return
    const res = await onRestoreRealEstateProject(domainId, project.id)
    if (res?.ok) {
      await refresh()
      setMessage('Project restored to draft. Review and activate it when ready.')
    } else {
      setMessage((res as any)?.error || 'Could not restore project.')
    }
  }

  if (!domainId) {
    return (
      <div className="p-6 text-center text-muted-foreground">
        <h2 className="text-lg font-medium mb-2">Select a domain</h2>
        <p className="text-sm">Choose a domain to manage its real-estate projects.</p>
      </div>
    )
  }

  return (
    <div>

      {message && (
        <div className="mb-4 px-3 py-2 rounded border text-sm bg-muted/50">{message}</div>
      )}

      {canManage && (
        <div className="mb-6">
          <CsvImport
            noun="projects"
            template={PROJECTS_TEMPLATE}
            templateName="projects-template.csv"
            run={(csv, commit) => onImportRealEstateProjects(domainId, csv, commit)}
            onImported={() => void refresh()}
          />
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <h2 className="text-sm font-bold mb-4">Projects ({projects.length})</h2>
          <div className="space-y-2">
            {projects.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                No projects yet. Existing chatbot and questionnaire behavior is unchanged.
              </p>
            ) : (
              projects.map((project) => (
                <div key={project.id} className="flex items-start justify-between p-3 rounded-lg border">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded ${STATUS_STYLES[project.status] || ''}`}>
                        {project.status}
                      </span>
                      <span className="text-[10px] text-muted-foreground">{project.type}</span>
                      {!project.isPublic && (
                        <span className="text-[10px] text-amber-600 bg-amber-50 px-2 py-0.5 rounded">
                          Not public
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-medium truncate">{project.name}</div>
                    <div className="text-[10px] text-muted-foreground">
                      /{project.slug}
                      {project.city ? ` · ${project.city}` : ''}
                      {' · '}
                      {project._count?.knowledgeItems ?? 0} knowledge ·{' '}
                      {project._count?.chatRooms ?? 0} conversations
                    </div>
                    <Link
                      href={`/projects/${project.id}/units`}
                      className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      {project.units?.total
                        ? `Units: ${project.units.available} of ${project.units.total} available`
                        : canManage
                          ? 'Add units and prices'
                          : 'Units'}
                      <ChevronRight className="size-3" aria-hidden />
                    </Link>
                    {project.aliases.length > 0 && (
                      <div className="text-[10px] text-muted-foreground mt-1">
                        Aliases: {project.aliases.join(', ')}
                      </div>
                    )}
                  </div>
                  {canManage && (
                    <div className="flex gap-1">
                      <button
                        onClick={() => startEdit(project)}
                        className="p-2 text-xs text-blue-600 hover:bg-blue-50 rounded"
                      >
                        Edit
                      </button>
                      {project.status === 'ARCHIVED' ? (
                        <button
                          onClick={() => restore(project)}
                          className="p-2 text-xs text-emerald-600 hover:bg-emerald-50 rounded"
                        >
                          Restore
                        </button>
                      ) : (
                        <button
                          onClick={() => archive(project)}
                          className="p-2 text-xs text-red-600 hover:bg-red-50 rounded"
                        >
                          Archive
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {canManage && (
          <div className="lg:col-span-1">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold">{editing ? 'Edit Project' : 'Add Project'}</h2>
              {editing && (
                <button onClick={startCreate} className="text-xs text-muted-foreground hover:underline">
                  New instead
                </button>
              )}
            </div>
            <div className="p-4 rounded-xl border bg-muted/50 space-y-3">
              <Field label="Name">
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full px-2 py-1 rounded border text-sm"
                  maxLength={200}
                />
              </Field>
              <Field label="Slug (optional)">
                <input
                  value={form.slug}
                  onChange={(e) => setForm({ ...form, slug: e.target.value })}
                  placeholder="e.g. al-sana-heights"
                  className="w-full px-2 py-1 rounded border text-sm"
                  maxLength={120}
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Type">
                  <select
                    value={form.type}
                    onChange={(e) => setForm({ ...form, type: e.target.value })}
                    className="w-full dark:bg-black dark:text-white px-2 py-1 rounded border text-sm"
                  >
                    {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </Field>
                <Field label="Status">
                  <select
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value })}
                    className="w-full dark:bg-black dark:text-white px-2 py-1 rounded border text-sm"
                  >
                    {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="City">
                  <input
                    value={form.city}
                    onChange={(e) => setForm({ ...form, city: e.target.value })}
                    className="w-full px-2 py-1 rounded border text-sm"
                    maxLength={120}
                  />
                </Field>
                <Field label="Location">
                  <input
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    className="w-full px-2 py-1 rounded border text-sm"
                    maxLength={200}
                  />
                </Field>
              </div>
              <Field label="Description">
                <textarea
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  rows={3}
                  className="w-full px-2 py-1 rounded border text-sm"
                  maxLength={4000}
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Price from (text)">
                  <input
                    value={form.priceFrom}
                    onChange={(e) => setForm({ ...form, priceFrom: e.target.value })}
                    className="w-full px-2 py-1 rounded border text-sm"
                    maxLength={80}
                  />
                </Field>
                <Field label="Currency">
                  <input
                    value={form.currency}
                    onChange={(e) => setForm({ ...form, currency: e.target.value })}
                    className="w-full px-2 py-1 rounded border text-sm"
                    maxLength={8}
                  />
                </Field>
              </div>
              <Field label="Aliases (comma separated)">
                <input
                  value={form.aliases}
                  onChange={(e) => setForm({ ...form, aliases: e.target.value })}
                  placeholder="Urdu / Roman Urdu names"
                  className="w-full px-2 py-1 rounded border text-sm"
                />
              </Field>
              <label className="flex items-center gap-2 text-xs font-bold text-muted-foreground">
                <input
                  type="checkbox"
                  checked={form.isPublic}
                  onChange={(e) => setForm({ ...form, isPublic: e.target.checked })}
                  className="rounded border text-blue-600"
                />
                Publicly presentable
              </label>
              <div className="flex gap-2 pt-2">
                <button
                  onClick={save}
                  disabled={saving || !form.name.trim()}
                  className="px-4 py-2 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {saving ? 'Saving…' : editing ? 'Update' : 'Add'}
                </button>
                {editing && (
                  <button
                    onClick={startCreate}
                    className="px-4 py-2 rounded border hover:bg-muted"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-bold text-muted-foreground">{label}</label>
      {children}
    </div>
  )
}
