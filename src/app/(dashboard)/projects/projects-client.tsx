'use client'

import Link from 'next/link'
import { useState, useTransition } from 'react'
import { BookOpen, Building2, ChevronRight, FileUp, Loader2, MapPin, MessageSquare, MoreHorizontal, Plus, ShieldCheck, Target } from 'lucide-react'
import { toast } from 'sonner'
import {
  onArchiveRealEstateProject,
  onCreateRealEstateProject,
  onGetRealEstateProjects,
  onImportRealEstateProjects,
  onRestoreRealEstateProject,
  onUpdateRealEstateProject,
} from '@/actions/projects'
import { CsvImport } from '@/components/imports/csv-import'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { formatMoney, pkrInWords } from '@/lib/payment-plans'
import { cn } from '@/lib/utils'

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
  _count?: { knowledgeItems: number; chatRooms: number; leads?: number }
  units?: { total: number; available: number; availableFrom: number | null }
}

type Props = { domainId: string; canManage: boolean; initialProjects: Project[] }

const TYPES: Record<string, string> = { RESIDENTIAL: 'Residential', COMMERCIAL: 'Commercial', MIXED_USE: 'Mixed use', LAND: 'Plots / land' }

const STATUS: Record<string, { label: string; hint: string; className: string }> = {
  ACTIVE: { label: 'Live', hint: 'The AI and the widget offer it', className: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/20' },
  DRAFT: { label: 'Draft', hint: 'Only your team sees it', className: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/20' },
  ARCHIVED: { label: 'Archived', hint: 'Sold out or withdrawn', className: 'bg-muted text-muted-foreground ring-border' },
}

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

const EMPTY: FormState = { name: '', slug: '', type: 'RESIDENTIAL', status: 'ACTIVE', isPublic: true, city: '', location: '', description: '', priceFrom: '', currency: 'PKR', aliases: '' }

const ERRORS: Record<string, string> = {
  PROJECT_NAME_EXISTS: 'You already have a project with this name.',
  PROJECT_SLUG_EXISTS: 'Another project already uses this web address. Change it under "Web address".',
  VALIDATION: 'Check the fields: the name is required.',
  FORBIDDEN: 'Only the website owner can change projects.',
}

const card = 'rounded-xl border bg-card shadow-xs'
const button = 'inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-50'
const primary = 'inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50'
const field = 'w-full rounded-lg border bg-card px-3 py-2 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20'

function unitPrice(amount: number, currency: string | null) {
  const c = currency || 'PKR'
  return pkrInWords(amount, c) ?? formatMoney(amount, c)
}

export function ProjectsClient({ domainId, canManage, initialProjects }: Props) {
  const [projects, setProjects] = useState<Project[]>(initialProjects)
  const [editing, setEditing] = useState<{ id: string | null; form: FormState } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, startSaving] = useTransition()
  const [importing, setImporting] = useState(false)
  const [archiving, setArchiving] = useState<Project | null>(null)

  const refresh = async () => {
    const res = await onGetRealEstateProjects(domainId)
    if (res?.ok) setProjects(((res.data as { projects?: Project[] }).projects ?? []) as Project[])
  }

  const open = (p?: Project) => {
    setError(null)
    setEditing(
      p
        ? {
            id: p.id,
            form: {
              name: p.name,
              slug: p.slug,
              type: p.type,
              status: p.status,
              isPublic: p.isPublic,
              city: p.city ?? '',
              location: p.location ?? '',
              description: p.description ?? '',
              priceFrom: p.priceFrom ?? '',
              currency: p.currency ?? 'PKR',
              aliases: p.aliases.join(', '),
            },
          }
        : { id: null, form: EMPTY },
    )
  }

  const save = () => {
    if (!editing) return
    const f = editing.form
    const input = {
      name: f.name,
      slug: f.slug.trim() || undefined,
      type: f.type as 'RESIDENTIAL',
      status: f.status as 'ACTIVE',
      isPublic: f.isPublic,
      city: f.city.trim() || null,
      location: f.location.trim() || null,
      description: f.description.trim() || null,
      priceFrom: f.priceFrom.trim() || null,
      currency: f.currency.trim() || null,
      aliases: f.aliases.split(',').map((a) => a.trim()).filter(Boolean),
    }
    startSaving(async () => {
      const res = editing.id ? await onUpdateRealEstateProject(domainId, editing.id, input) : await onCreateRealEstateProject(domainId, input)
      if (!res?.ok) return setError(ERRORS[res.error] ?? 'Could not save the project. Try again.')
      setEditing(null)
      await refresh()
      toast.success(editing.id ? 'Project saved' : 'Project added. Add its units and prices next.')
    })
  }

  const setStatus = async (p: Project, to: 'ARCHIVED' | 'RESTORE') => {
    const res = to === 'ARCHIVED' ? await onArchiveRealEstateProject(domainId, p.id) : await onRestoreRealEstateProject(domainId, p.id)
    if (!res?.ok) return toast.error(ERRORS[res.error] ?? 'Could not change the project.')
    await refresh()
    toast.success(to === 'ARCHIVED' ? `${p.name} archived. Visitors no longer see it.` : `${p.name} restored as a draft.`)
  }

  const groups = [
    { key: 'ACTIVE', title: 'Live', rows: projects.filter((p) => p.status === 'ACTIVE') },
    { key: 'DRAFT', title: 'Drafts', rows: projects.filter((p) => p.status === 'DRAFT') },
  ]
  const archived = projects.filter((p) => p.status === 'ARCHIVED')

  const projectCard = (p: Project) => {
    const status = STATUS[p.status] ?? STATUS.DRAFT!
    const u = p.units ?? { total: 0, available: 0, availableFrom: null }
    const place = [p.location, p.city].filter(Boolean).join(', ')
    return (
      <li key={p.id} className={cn(card, 'flex flex-col p-4', p.status === 'ARCHIVED' && 'bg-muted/40')}>
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Building2 className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate font-semibold">{p.name}</h3>
              <span className={cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', status.className)}>{status.label}</span>
              {!p.isPublic && p.status === 'ACTIVE' && <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">Hidden from visitors</span>}
            </div>
            <p className="mt-0.5 flex items-center gap-1 truncate text-sm text-muted-foreground">
              {TYPES[p.type] ?? p.type}
              {place && (
                <>
                  <span aria-hidden>·</span>
                  <MapPin className="size-3.5 shrink-0" />
                  <span className="truncate">{place}</span>
                </>
              )}
            </p>
          </div>
          {canManage && (
            <DropdownMenu>
              <DropdownMenuTrigger className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Actions for ${p.name}`}>
                <MoreHorizontal className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => open(p)}>Edit details</DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href={`/projects/${p.id}/units`}>Units and prices</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href={`/projects/${p.id}/approvals`}>Approvals and buyer page</Link>
                </DropdownMenuItem>
                {p.status === 'ARCHIVED' ? (
                  <DropdownMenuItem onSelect={() => void setStatus(p, 'RESTORE')}>Restore</DropdownMenuItem>
                ) : (
                  <DropdownMenuItem className="text-destructive" onSelect={() => setArchiving(p)}>
                    Archive…
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {p.description && <p className="mt-3 line-clamp-2 text-sm text-muted-foreground">{p.description}</p>}

        <dl className="mt-4 grid grid-cols-3 gap-2 rounded-lg bg-muted/50 p-3 text-center">
          <div>
            <dt className="text-xs text-muted-foreground">Available</dt>
            <dd className="text-sm font-semibold tabular-nums">{u.total ? `${u.available} of ${u.total}` : '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">From</dt>
            <dd className="truncate text-sm font-semibold">{u.availableFrom != null ? unitPrice(u.availableFrom, p.currency) : p.priceFrom || '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Leads</dt>
            <dd className="text-sm font-semibold tabular-nums">{p._count?.leads ?? 0}</dd>
          </div>
        </dl>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <Link href={`/projects/${p.id}/units`} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
            {u.total ? 'Units and prices' : canManage ? 'Add units and prices' : 'Units'}
            <ChevronRight className="size-3.5" />
          </Link>
          <Link href={`/projects/${p.id}/approvals`} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
            <ShieldCheck className="size-3.5" /> Approvals
          </Link>
          <Link href="/knowledge" className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
            <BookOpen className="size-3.5" /> {p._count?.knowledgeItems ?? 0} answers
          </Link>
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <MessageSquare className="size-3.5" /> {p._count?.chatRooms ?? 0} chats
          </span>
        </div>
        {p.status === 'ACTIVE' && !u.total && (
          <p className="mt-3 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
            <Target className="mt-px size-3.5 shrink-0" /> No units yet, so the AI can&apos;t offer specific units or prices.
          </p>
        )}
      </li>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Your projects</h2>
          <p className="text-sm text-muted-foreground">Live projects are offered by the widget and the AI. Add units so it only offers what is still free.</p>
        </div>
        {canManage && (
          <div className="flex gap-2">
            <button type="button" className={cn(button, importing && 'bg-muted')} aria-expanded={importing} onClick={() => setImporting((v) => !v)}>
              <FileUp className="size-4" /> Import CSV
            </button>
            <button type="button" className={primary} onClick={() => open()}>
              <Plus className="size-4" /> Add project
            </button>
          </div>
        )}
      </div>

      {importing && canManage && (
        <div className={cn(card, 'p-4')}>
          <CsvImport noun="projects" template={PROJECTS_TEMPLATE} templateName="projects-template.csv" run={(csv, commit) => onImportRealEstateProjects(domainId, csv, commit)} onImported={() => void refresh()} />
        </div>
      )}

      {projects.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card px-6 py-12 text-center">
          <Building2 className="mx-auto size-6 text-muted-foreground" />
          <p className="mt-2 font-medium">No projects yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">Add the societies, towers or plots you sell. The widget lets visitors pick one, and the AI answers about it.</p>
        </div>
      ) : (
        groups
          .filter((g) => g.rows.length > 0)
          .map((g) => (
            <section key={g.key} className="space-y-3">
              <h3 className="flex items-baseline gap-2 text-sm font-semibold">
                {g.title} <span className="text-xs font-normal text-muted-foreground">{g.rows.length}</span>
              </h3>
              <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{g.rows.map(projectCard)}</ul>
            </section>
          ))
      )}

      {archived.length > 0 && (
        <details className="group space-y-3">
          <summary className="cursor-pointer text-sm font-semibold text-muted-foreground hover:text-foreground">
            Archived <span className="text-xs font-normal">{archived.length}</span>
          </summary>
          <ul className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">{archived.map(projectCard)}</ul>
        </details>
      )}

      <Sheet open={!!editing} onOpenChange={(o) => !o && !saving && setEditing(null)}>
        <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          {editing && (
            <>
              <SheetHeader className="border-b p-5">
                <SheetTitle>{editing.id ? 'Edit project' : 'New project'}</SheetTitle>
                <SheetDescription>The AI uses these details when buyers ask about the project.</SheetDescription>
              </SheetHeader>
              <form
                className="flex min-h-0 flex-1 flex-col"
                onSubmit={(e) => {
                  e.preventDefault()
                  save()
                }}
              >
                <ProjectFields form={editing.form} onChange={(form) => setEditing({ ...editing, form })} isNew={!editing.id} />
                {error && (
                  <p role="alert" className="mx-5 mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                    {error}
                  </p>
                )}
                <div className="flex justify-end gap-2 border-t p-4">
                  <button type="button" className={button} onClick={() => setEditing(null)} disabled={saving}>
                    Cancel
                  </button>
                  <button type="submit" className={primary} disabled={saving || !editing.form.name.trim()}>
                    {saving && <Loader2 className="size-4 animate-spin" />}
                    {editing.id ? 'Save project' : 'Add project'}
                  </button>
                </div>
              </form>
            </>
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!archiving} onOpenChange={(o) => !o && setArchiving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {archiving?.name}?</AlertDialogTitle>
            <AlertDialogDescription>The widget and the AI stop offering it. Its leads, chats, units and answers are kept, and you can restore it later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it live</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (archiving) void setStatus(archiving, 'ARCHIVED')
                setArchiving(null)
              }}
            >
              Archive
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function ProjectFields({ form, onChange, isNew }: { form: FormState; onChange: (f: FormState) => void; isNew: boolean }) {
  const set = (patch: Partial<FormState>) => onChange({ ...form, ...patch })
  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
      <label className="block space-y-1.5">
        <span className="text-sm font-medium">Project name</span>
        <input autoFocus value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Skyline Heights" className={field} maxLength={200} />
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Type</span>
          <select value={form.type} onChange={(e) => set({ type: e.target.value })} className={cn(field, 'h-9 py-0')}>
            {Object.entries(TYPES).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Status</span>
          <select value={form.status} onChange={(e) => set({ status: e.target.value })} className={cn(field, 'h-9 py-0')}>
            {Object.entries(STATUS).map(([v, s]) => (
              <option key={v} value={v}>
                {s.label}
              </option>
            ))}
          </select>
          <span className="block text-xs text-muted-foreground">{STATUS[form.status]?.hint}.</span>
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Area</span>
          <input value={form.location} onChange={(e) => set({ location: e.target.value })} placeholder="e.g. DHA Phase 6" className={field} maxLength={200} />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">City</span>
          <input value={form.city} onChange={(e) => set({ city: e.target.value })} placeholder="e.g. Lahore" className={field} maxLength={120} />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Prices start at</span>
          <input value={form.priceFrom} onChange={(e) => set({ priceFrom: e.target.value })} placeholder="e.g. 2.5 crore" className={field} maxLength={80} />
          <span className="block text-xs text-muted-foreground">Shown until you add units with prices.</span>
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Currency</span>
          <input value={form.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} placeholder="PKR" className={field} maxLength={8} />
        </label>
      </div>

      <label className="block space-y-1.5">
        <span className="text-sm font-medium">About the project</span>
        <textarea rows={4} value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="e.g. 2 and 3 bed apartments, possession June 2028, gym and rooftop garden." className={field} maxLength={4000} />
      </label>

      <label className="block space-y-1.5">
        <span className="text-sm font-medium">Other names buyers use</span>
        <input value={form.aliases} onChange={(e) => set({ aliases: e.target.value })} placeholder="e.g. Skyline, سکائی لائن" className={field} />
        <span className="block text-xs text-muted-foreground">Short names, Urdu or Roman Urdu spellings, separated by commas. The AI matches these too.</span>
      </label>

      <label className="flex items-center justify-between gap-3 rounded-lg border p-3">
        <span>
          <span className="block text-sm font-medium">Show to visitors</span>
          <span className="block text-xs text-muted-foreground">When off, a live project is only used by your team.</span>
        </span>
        <Switch checked={form.isPublic} onCheckedChange={(v) => set({ isPublic: v })} />
      </label>

      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">Web address</summary>
        <label className="mt-2 block space-y-1.5">
          <input value={form.slug} onChange={(e) => set({ slug: e.target.value })} placeholder={isNew ? 'Made from the name' : ''} className={field} maxLength={120} />
          <span className="block text-xs text-muted-foreground">Used in links and imports. Leave it as it is unless you need a specific one.</span>
        </label>
      </details>
    </div>
  )
}
