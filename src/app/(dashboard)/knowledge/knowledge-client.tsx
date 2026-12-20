'use client'

import Link from 'next/link'
import { useDeferredValue, useMemo, useState, useTransition } from 'react'
import { BookOpen, FileUp, Loader2, MoreHorizontal, Plus, Search, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { onDeleteKnowledgeItem, onGetKnowledgeItems, onImportKnowledgeItems, onSetKnowledgeActive, onUpsertKnowledgeItem } from '@/actions/knowledge'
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
import {
  EMPTY_KNOWLEDGE_FILTER,
  filterKnowledge,
  groupKnowledge,
  knowledgeCategories,
  knowledgeError,
  type KnowledgeFilter,
  type KnowledgeRow,
} from '@/lib/knowledge'
import { cn } from '@/lib/utils'

const KNOWLEDGE_TEMPLATE = [
  'question,answer,project,category',
  'What payment plans do you offer?,"25% down payment, the rest in 12 quarterly instalments over 3 years.",Skyline Heights,Payment',
  'Where is your office?,"Office 12, Main Boulevard, DHA Phase 6, Lahore. Open Monday to Saturday, 10 am to 7 pm.",,Company',
].join('\n')

type Project = { id: string; name: string; status: string }

type Props = {
  domainId: string
  initialItems: KnowledgeRow[]
  projects: Project[]
  canEdit: boolean
  /** Active answers a website should have before the AI talks to visitors. */
  recommended: number
}

type Draft = { id: string | null; title: string; content: string; category: string; projectId: string; isActive: boolean }

const card = 'rounded-xl border bg-card shadow-xs'
const button = 'inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-50'
const primary = 'inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50'
const field = 'w-full rounded-lg border bg-card px-3 py-2 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20'
const select = 'h-9 rounded-lg border bg-card px-2.5 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20'

export function KnowledgeClient({ domainId, initialItems, projects, canEdit, recommended }: Props) {
  const [items, setItems] = useState(initialItems)
  const [filter, setFilter] = useState<KnowledgeFilter>(EMPTY_KNOWLEDGE_FILTER)
  const q = useDeferredValue(filter.q)
  const [importing, setImporting] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, startSaving] = useTransition()
  const [deleting, setDeleting] = useState<KnowledgeRow | null>(null)

  const categories = useMemo(() => knowledgeCategories(items), [items])
  const shown = useMemo(() => filterKnowledge(items, { ...filter, q }), [items, filter, q])
  const groups = useMemo(() => groupKnowledge(shown, projects), [shown, projects])
  const activeCount = items.filter((i) => i.isActive).length
  const filtered = filter.q || filter.projectId !== 'all' || filter.category || filter.status !== 'all'

  const set = (patch: Partial<KnowledgeFilter>) => setFilter((f) => ({ ...f, ...patch }))
  const reload = () => void onGetKnowledgeItems(domainId).then((r) => r.ok && setItems(r.data.items))

  const openEditor = (row?: KnowledgeRow) => {
    setError(null)
    setDraft(
      row
        ? { id: row.id, title: row.title, content: row.content, category: row.category ?? '', projectId: row.projectId ?? '', isActive: row.isActive }
        : // A new answer starts in the project being looked at.
          { id: null, title: '', content: '', category: filter.category ?? '', projectId: filter.projectId === 'all' || filter.projectId === 'general' ? '' : filter.projectId, isActive: true },
    )
  }

  const save = () => {
    if (!draft) return
    startSaving(async () => {
      const res = await onUpsertKnowledgeItem(domainId, draft.id, {
        title: draft.title,
        content: draft.content,
        category: draft.category.trim() || null,
        projectId: draft.projectId || null,
        isActive: draft.isActive,
      })
      if (!res.ok) return setError(knowledgeError(res.error))
      const item = res.data.item
      setItems((prev) => [item, ...prev.filter((i) => i.id !== item.id)])
      setDraft(null)
      toast.success(draft.id ? 'Answer saved' : 'Answer added. The AI can use it now.')
    })
  }

  const toggle = (row: KnowledgeRow, isActive: boolean) => {
    setItems((prev) => prev.map((i) => (i.id === row.id ? { ...i, isActive } : i)))
    void onSetKnowledgeActive(domainId, row.id, isActive).then((res) => {
      if (res.ok) return
      setItems((prev) => prev.map((i) => (i.id === row.id ? { ...i, isActive: row.isActive } : i)))
      toast.error(knowledgeError(res.error))
    })
  }

  const remove = (row: KnowledgeRow) =>
    void onDeleteKnowledgeItem(domainId, row.id).then((res) => {
      if (res.ok || res.error === 'NOT_FOUND') {
        setItems((prev) => prev.filter((i) => i.id !== row.id))
        toast.success('Answer deleted')
      } else toast.error(knowledgeError(res.error))
    })

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Answers the AI can give</h2>
          <p className="text-sm text-muted-foreground">
            {activeCount} on{items.length > activeCount ? `, ${items.length - activeCount} off` : ''}.{' '}
            {activeCount < recommended
              ? `Add at least ${recommended - activeCount} more so the AI can answer common questions about prices, payment plans and locations.`
              : 'Project answers are only used when the visitor asks about that project.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/settings?tab=ai" className={button}>
            <Sparkles className="size-4" /> Test the AI
          </Link>
          {canEdit && (
            <>
              <button type="button" className={cn(button, importing && 'bg-muted')} onClick={() => setImporting((v) => !v)} aria-expanded={importing}>
                <FileUp className="size-4" /> Import CSV
              </button>
              <button type="button" className={primary} onClick={() => openEditor()}>
                <Plus className="size-4" /> Add answer
              </button>
            </>
          )}
        </div>
      </div>

      {importing && canEdit && (
        <div className={cn(card, 'p-4')}>
          <CsvImport
            noun="FAQs"
            template={KNOWLEDGE_TEMPLATE}
            templateName="knowledge-template.csv"
            run={(csv, commit) => onImportKnowledgeItems(domainId, csv, commit)}
            onImported={reload}
          />
        </div>
      )}

      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={filter.q}
              onChange={(e) => set({ q: e.target.value })}
              placeholder="Search questions and answers"
              aria-label="Search questions and answers"
              className={cn(field, 'h-9 py-0 pl-9')}
            />
          </label>
          <select aria-label="Project" value={filter.projectId} onChange={(e) => set({ projectId: e.target.value })} className={select}>
            <option value="all">All projects</option>
            <option value="general">General company</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select aria-label="Category" value={filter.category ?? ''} onChange={(e) => set({ category: e.target.value || null })} className={select}>
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select aria-label="Status" value={filter.status} onChange={(e) => set({ status: e.target.value as KnowledgeFilter['status'] })} className={select}>
            <option value="all">On and off</option>
            <option value="on">On</option>
            <option value="off">Off</option>
          </select>
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card px-6 py-12 text-center">
          <BookOpen className="mx-auto size-6 text-muted-foreground" />
          <p className="mt-2 font-medium">No answers yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            The AI only answers from what you add here. Start with your prices, payment plans, office address and possession dates, or import them from a spreadsheet.
          </p>
        </div>
      ) : groups.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card px-6 py-10 text-center text-sm text-muted-foreground">
          Nothing matches.{' '}
          {filtered && (
            <button type="button" className="font-medium text-primary hover:underline" onClick={() => setFilter(EMPTY_KNOWLEDGE_FILTER)}>
              Clear filters
            </button>
          )}
        </div>
      ) : (
        groups.map((g) => (
          <section key={g.key} className="space-y-2">
            <h3 className="flex items-baseline gap-2 text-sm font-semibold">
              {g.title}
              <span className="text-xs font-normal text-muted-foreground">{g.rows.length}</span>
            </h3>
            <ul className={cn(card, 'divide-y')}>
              {g.rows.map((row) => (
                <li key={row.id} className={cn('flex items-start gap-3 px-4 py-3', !row.isActive && 'bg-muted/40')}>
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left disabled:cursor-default"
                    onClick={() => openEditor(row)}
                    disabled={!canEdit}
                  >
                    <p className={cn('text-sm font-medium', !row.isActive && 'text-muted-foreground')}>{row.title}</p>
                    <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{row.content}</p>
                    {(row.category || !row.isActive) && (
                      <div className="mt-1.5 flex gap-1.5 text-xs">
                        {row.category && <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground">{row.category}</span>}
                        {!row.isActive && <span className="rounded-md border px-1.5 py-0.5 text-muted-foreground">Off: the AI does not use it</span>}
                      </div>
                    )}
                  </button>
                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-1 pt-0.5">
                      <Switch checked={row.isActive} onCheckedChange={(v) => toggle(row, v)} aria-label={row.isActive ? 'Turn off' : 'Turn on'} />
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                          aria-label="More"
                        >
                          <MoreHorizontal className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => openEditor(row)}>Edit</DropdownMenuItem>
                          <DropdownMenuItem className="text-destructive" onSelect={() => setDeleting(row)}>
                            <Trash2 className="size-4" /> Delete…
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      <Sheet open={!!draft} onOpenChange={(open) => !open && !saving && setDraft(null)}>
        <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          {draft && (
            <>
              <SheetHeader className="border-b p-5">
                <SheetTitle>{draft.id ? 'Edit answer' : 'New answer'}</SheetTitle>
                <SheetDescription>Write it the way a good salesperson would say it. The AI uses it as the facts and keeps to them.</SheetDescription>
              </SheetHeader>
              <form
                className="flex min-h-0 flex-1 flex-col"
                onSubmit={(e) => {
                  e.preventDefault()
                  save()
                }}
              >
                <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium">Question</span>
                    <input
                      autoFocus
                      value={draft.title}
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      placeholder="e.g. Is parking included?"
                      className={field}
                      maxLength={200}
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium">Answer</span>
                    <textarea
                      rows={7}
                      value={draft.content}
                      onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                      placeholder="e.g. One covered parking space comes with every 2 and 3 bed apartment."
                      className={field}
                      maxLength={10000}
                    />
                    <span className="block text-right text-xs text-muted-foreground">{draft.content.length.toLocaleString()} / 10,000</span>
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium">Applies to</span>
                    <select value={draft.projectId} onChange={(e) => setDraft({ ...draft, projectId: e.target.value })} className={cn(field, 'h-9 py-0')}>
                      <option value="">General company (every project)</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.status !== 'ACTIVE' ? ` (${p.status.toLowerCase()})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium">
                      Category <span className="font-normal text-muted-foreground">(optional)</span>
                    </span>
                    <input
                      value={draft.category}
                      onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                      list="knowledge-categories"
                      placeholder="e.g. Payment, Location, Legal"
                      className={field}
                      maxLength={100}
                    />
                    <datalist id="knowledge-categories">
                      {categories.map((c) => (
                        <option key={c} value={c} />
                      ))}
                    </datalist>
                  </label>
                  <label className="flex items-center justify-between gap-3 rounded-lg border p-3">
                    <span>
                      <span className="block text-sm font-medium">The AI can use this</span>
                      <span className="block text-xs text-muted-foreground">Turn off to keep it without the AI using it.</span>
                    </span>
                    <Switch checked={draft.isActive} onCheckedChange={(v) => setDraft({ ...draft, isActive: v })} />
                  </label>
                  {error && (
                    <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                      {error}
                    </p>
                  )}
                </div>
                <div className="flex justify-end gap-2 border-t p-4">
                  <button type="button" className={button} onClick={() => setDraft(null)} disabled={saving}>
                    Cancel
                  </button>
                  <button type="submit" className={primary} disabled={saving || !draft.title.trim() || !draft.content.trim()}>
                    {saving && <Loader2 className="size-4 animate-spin" />}
                    {draft.id ? 'Save answer' : 'Add answer'}
                  </button>
                </div>
              </form>
            </>
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this answer?</AlertDialogTitle>
            <AlertDialogDescription>
              The AI will stop using &ldquo;{deleting?.title}&rdquo;. This can&apos;t be undone; to keep it for later, turn it off instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() => {
                if (deleting) remove(deleting)
                setDeleting(null)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
