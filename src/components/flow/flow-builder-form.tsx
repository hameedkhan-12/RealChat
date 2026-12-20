'use client'

import { useMemo, useState, useTransition } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, CornerDownRight, Loader2, MoreHorizontal, Pencil, Plus, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { onDeleteFlowStep, onReorderFlowSteps, onUpsertFlowStep } from '@/actions/settings'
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import {
  FLOW_END,
  FLOW_STEP_TYPES,
  FLOW_TYPE_LABELS,
  SAVE_AS,
  flowWarnings,
  isChoice,
  saveAsOf,
  typeForSaveAs,
  type BuilderStep,
  type FlowStepKind,
  type SaveAs,
} from '@/lib/flow-builder'
import { cn } from '@/lib/utils'

type Props = {
  domainId: string
  initialSteps: BuilderStep[]
  /** Active, public projects: what a project question offers. */
  projectNames: string[]
  canEdit: boolean
}

type Draft = {
  id: string | null
  prompt: string
  type: FlowStepKind
  options: { label: string; nextStepKey?: string }[]
  saveAs: SaveAs
  required: boolean
  isActive: boolean
}

const NEW_DRAFT: Draft = { id: null, prompt: '', type: 'CHOICE', options: [{ label: '' }, { label: '' }], saveAs: 'NONE', required: true, isActive: true }

const card = 'rounded-xl border bg-card shadow-xs'
const button = 'inline-flex h-9 items-center gap-1.5 rounded-lg border bg-card px-3 text-sm font-medium transition-colors hover:bg-muted disabled:opacity-50'
const primary = 'inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50'
const field = 'w-full rounded-lg border bg-card px-3 py-2 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-60'
const iconButton = 'inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30'

export function FlowBuilderForm({ domainId, initialSteps, projectNames, canEdit }: Props) {
  const [steps, setSteps] = useState(initialSteps)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, startSaving] = useTransition()
  const [deleting, setDeleting] = useState<BuilderStep | null>(null)
  const [previewKey, setPreviewKey] = useState<string | null>(null)

  const warnings = useMemo(() => flowWarnings(steps), [steps])
  const active = steps.filter((s) => s.isActive)
  const byKey = useMemo(() => new Map(steps.map((s) => [s.key, s])), [steps])

  const apply = (res: FlowResult, ok?: string) => {
    if (res.ok) {
      setSteps(res.data.steps)
      if (ok) toast.success(ok)
      return true
    }
    toast.error(res.error)
    return false
  }

  const openEditor = (s?: BuilderStep) => {
    setError(null)
    setDraft(
      s
        ? { id: s.id, prompt: s.prompt, type: s.type, options: s.options.map((o) => ({ label: o.value || o.label, nextStepKey: o.nextStepKey })), saveAs: saveAsOf(s), required: s.required, isActive: s.isActive }
        : { ...NEW_DRAFT, options: NEW_DRAFT.options.map((o) => ({ ...o })) },
    )
  }

  const save = () => {
    if (!draft) return
    const options = draft.options.filter((o) => o.label.trim())
    startSaving(async () => {
      const res = await onUpsertFlowStep(domainId, draft.id, {
        prompt: draft.prompt,
        type: draft.type,
        options,
        saveAs: draft.saveAs,
        required: draft.required,
        isActive: draft.isActive,
      })
      if (res.ok) {
        setSteps(res.data.steps)
        setDraft(null)
        toast.success(draft.id ? 'Question saved' : 'Question added at the end')
      } else setError(res.error)
    })
  }

  const move = (index: number, by: -1 | 1) => {
    const next = [...steps]
    const [s] = next.splice(index, 1)
    next.splice(index + by, 0, s!)
    const before = steps
    setSteps(next) // feels instant; put back if the server says no
    void onReorderFlowSteps(domainId, next.map((x) => x.id)).then((res) => {
      if (!apply(res)) setSteps(before)
    })
  }

  const toggle = (s: BuilderStep) =>
    void onUpsertFlowStep(domainId, s.id, {
      prompt: s.prompt,
      type: s.type,
      options: s.options.map((o) => ({ label: o.value || o.label, nextStepKey: o.nextStepKey })),
      saveAs: saveAsOf(s),
      required: s.required,
      isActive: !s.isActive,
    }).then((res) => apply(res, s.isActive ? 'Question turned off. Visitors will not see it.' : 'Question turned on'))

  const remove = (s: BuilderStep) => void onDeleteFlowStep(domainId, s.id).then((res) => apply(res, 'Question deleted'))

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Questions</h2>
            <p className="text-sm text-muted-foreground">
              Asked in this order before a visitor becomes a lead. {active.length} on{steps.length > active.length ? `, ${steps.length - active.length} off` : ''}.
            </p>
          </div>
          {canEdit && (
            <button type="button" className={primary} onClick={() => openEditor()}>
              <Plus className="size-4" /> Add question
            </button>
          )}
        </div>

        {steps.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-card px-6 py-12 text-center">
            <p className="font-medium">No questions yet</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              Without questions, the widget goes straight to the chat. Ask for the visitor&apos;s name, phone and what they are looking for, so every chat starts as a lead.
            </p>
          </div>
        ) : (
          <ol className="space-y-2">
            {steps.map((s, i) => {
              const saveAs = saveAsOf(s)
              const jumps = s.type === 'CHOICE' ? s.options.filter((o) => o.nextStepKey) : []
              const number = s.isActive ? active.indexOf(s) + 1 : null
              return (
                <li key={s.id} className={cn(card, 'flex gap-3 p-4', !s.isActive && 'bg-muted/40', previewKey === s.key && 'ring-2 ring-primary/30')}>
                  <span
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                      s.isActive ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {number ?? '–'}
                  </span>
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setPreviewKey(s.key)}>
                    <p className={cn('text-sm font-medium', !s.isActive && 'text-muted-foreground')}>{s.prompt}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="rounded-md bg-muted px-1.5 py-0.5">{s.qualificationField === 'PROJECT' ? 'Pick a project' : FLOW_TYPE_LABELS[s.type]}</span>
                      {saveAs !== 'NONE' && <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-primary">Saves {SAVE_AS[saveAs].replace(/^Buyer's (\w)/, (_, c: string) => c.toUpperCase()).replace(/ \(.*\)$/, '')}</span>}
                      {!s.required && <span>Optional</span>}
                      {!s.isActive && <span className="rounded-md border px-1.5 py-0.5">Off</span>}
                      {isChoice(s.type) && s.qualificationField !== 'PROJECT' && s.options.length > 0 && (
                        <span className="truncate">{s.options.map((o) => o.value).join(' · ')}</span>
                      )}
                    </div>
                    {jumps.length > 0 && (
                      <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                        {jumps.map((o) => (
                          <li key={o.value} className="flex items-center gap-1">
                            <CornerDownRight className="size-3" />
                            <span className="font-medium text-foreground">{o.value}</span>
                            {o.nextStepKey === FLOW_END ? ' ends the questions' : ` jumps to "${byKey.get(o.nextStepKey!)?.prompt ?? 'a deleted question'}"`}
                          </li>
                        ))}
                      </ul>
                    )}
                    {warnings[s.id]?.map((w) => (
                      <p key={w} className="mt-2 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                        <AlertTriangle className="mt-px size-3.5 shrink-0" /> {w}
                      </p>
                    ))}
                  </button>
                  {canEdit && (
                    <div className="flex shrink-0 items-start gap-0.5">
                      <button type="button" className={iconButton} aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                        <ArrowUp className="size-4" />
                      </button>
                      <button type="button" className={iconButton} aria-label="Move down" disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
                        <ArrowDown className="size-4" />
                      </button>
                      <button type="button" className={iconButton} aria-label="Edit" onClick={() => openEditor(s)}>
                        <Pencil className="size-4" />
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger className={iconButton} aria-label="More">
                          <MoreHorizontal className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => toggle(s)}>{s.isActive ? 'Turn off' : 'Turn on'}</DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem className="text-destructive" onSelect={() => setDeleting(s)}>
                            <Trash2 className="size-4" /> Delete…
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        )}
        {!canEdit && <p className="text-sm text-muted-foreground">Only the website owner can change the questions.</p>}
      </section>

      <aside className="lg:sticky lg:top-6 lg:self-start">
        <WidgetPreview steps={active} projectNames={projectNames} previewKey={previewKey} onPreview={setPreviewKey} />
      </aside>

      <Sheet open={!!draft} onOpenChange={(open) => !open && !saving && setDraft(null)}>
        <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          {draft && (
            <StepEditor
              draft={draft}
              setDraft={setDraft}
              others={active.filter((s) => s.id !== draft.id)}
              error={error}
              saving={saving}
              onSave={save}
              onCancel={() => setDraft(null)}
            />
          )}
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this question?</AlertDialogTitle>
            <AlertDialogDescription>
              &ldquo;{deleting?.prompt}&rdquo; will no longer be asked. Answers visitors already gave stay on their leads. To stop asking it for a while, turn it off instead.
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

/** Every flow action answers with the whole, updated list. */
type FlowResult = Awaited<ReturnType<typeof onDeleteFlowStep>>

function StepEditor({
  draft,
  setDraft,
  others,
  error,
  saving,
  onSave,
  onCancel,
}: {
  draft: Draft
  setDraft: (d: Draft) => void
  others: BuilderStep[]
  error: string | null
  saving: boolean
  onSave: () => void
  onCancel: () => void
}) {
  const forcedType = typeForSaveAs(draft.saveAs)
  const type = forcedType ?? draft.type
  const isProject = draft.saveAs === 'PROJECT'
  const showOptions = isChoice(type) && !isProject
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch })
  const setOption = (i: number, patch: Partial<Draft['options'][number]>) =>
    set({ options: draft.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) })

  return (
    <>
      <SheetHeader className="border-b p-5">
        <SheetTitle>{draft.id ? 'Edit question' : 'New question'}</SheetTitle>
        <SheetDescription>{draft.id ? 'Changes apply to visitors who start the chat from now on.' : 'New questions are added at the end. Move them with the arrows.'}</SheetDescription>
      </SheetHeader>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault()
          onSave()
        }}
      >
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Question</span>
            <textarea
              autoFocus
              rows={2}
              value={draft.prompt}
              onChange={(e) => set({ prompt: e.target.value })}
              placeholder="e.g. Are you looking to buy or rent?"
              className={field}
              maxLength={2000}
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Save the answer as</span>
            <select value={draft.saveAs} onChange={(e) => set({ saveAs: e.target.value as SaveAs })} className={cn(field, 'h-9 py-0')}>
              {Object.entries(SAVE_AS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <span className="block text-xs text-muted-foreground">
              {isProject
                ? 'The visitor picks from your active, public projects. Archived and draft projects are never shown.'
                : draft.saveAs === 'NONE'
                  ? 'The answer shows in the lead’s questionnaire answers.'
                  : 'The answer also fills this field on the lead, so your team and the AI can use it.'}
            </span>
          </label>

          {!isProject && (
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">How the visitor answers</span>
              <select
                value={type}
                disabled={!!forcedType}
                onChange={(e) => set({ type: e.target.value as FlowStepKind })}
                className={cn(field, 'h-9 py-0')}
              >
                {FLOW_STEP_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {FLOW_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
              {forcedType && <span className="block text-xs text-muted-foreground">Set by &ldquo;{SAVE_AS[draft.saveAs]}&rdquo;, so the widget can check the answer.</span>}
            </label>
          )}

          {showOptions && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Answers to pick from</legend>
              {type === 'CHOICE' && others.length > 0 && (
                <p className="text-xs text-muted-foreground">Each answer can lead to a different next question. Leave it on &ldquo;Next question&rdquo; to follow the list.</p>
              )}
              <ul className="space-y-2">
                {draft.options.map((o, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-2 sm:flex-nowrap">
                    <input
                      value={o.label}
                      onChange={(e) => setOption(i, { label: e.target.value })}
                      placeholder={`Answer ${i + 1}`}
                      aria-label={`Answer ${i + 1}`}
                      className={cn(field, 'h-9 min-w-0 flex-1 py-0')}
                      maxLength={200}
                    />
                    {type === 'CHOICE' && others.length > 0 && (
                      <select
                        aria-label={`After answer ${i + 1}`}
                        value={o.nextStepKey ?? ''}
                        onChange={(e) => setOption(i, { nextStepKey: e.target.value || undefined })}
                        className={cn(field, 'h-9 w-full py-0 sm:w-48')}
                      >
                        <option value="">Next question</option>
                        {others.map((s) => (
                          <option key={s.key} value={s.key}>
                            Then ask: {s.prompt.slice(0, 40)}
                          </option>
                        ))}
                        <option value={FLOW_END}>End the questions</option>
                      </select>
                    )}
                    <button
                      type="button"
                      className={iconButton}
                      aria-label={`Remove answer ${i + 1}`}
                      onClick={() => set({ options: draft.options.filter((_, j) => j !== i) })}
                    >
                      <X className="size-4" />
                    </button>
                  </li>
                ))}
              </ul>
              <button type="button" className={button} onClick={() => set({ options: [...draft.options, { label: '' }] })} disabled={draft.options.length >= 50}>
                <Plus className="size-4" /> Add answer
              </button>
            </fieldset>
          )}

          <div className="space-y-3 rounded-lg border p-3">
            <label className="flex items-center justify-between gap-3">
              <span>
                <span className="block text-sm font-medium">Visitor must answer</span>
                <span className="block text-xs text-muted-foreground">When off, the visitor can skip it.</span>
              </span>
              <Switch checked={draft.required} onCheckedChange={(v) => set({ required: v })} />
            </label>
            <label className="flex items-center justify-between gap-3">
              <span>
                <span className="block text-sm font-medium">Ask this question</span>
                <span className="block text-xs text-muted-foreground">Turn off to stop asking it without deleting it.</span>
              </span>
              <Switch checked={draft.isActive} onCheckedChange={(v) => set({ isActive: v })} />
            </label>
          </div>

          {error && (
            <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t p-4">
          <button type="button" className={button} onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className={primary} disabled={saving || !draft.prompt.trim()}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {draft.id ? 'Save question' : 'Add question'}
          </button>
        </div>
      </form>
    </>
  )
}

/** How the widget shows one question. Steps through the list in order; jumps show on the cards. */
function WidgetPreview({
  steps,
  projectNames,
  previewKey,
  onPreview,
}: {
  steps: BuilderStep[]
  projectNames: string[]
  previewKey: string | null
  onPreview: (key: string) => void
}) {
  const found = steps.findIndex((s) => s.key === previewKey)
  const index = found === -1 ? 0 : found
  const step = steps[index]
  const choices = step ? (step.qualificationField === 'PROJECT' ? projectNames : isChoice(step.type) ? step.options.map((o) => o.value) : []) : []
  const placeholder: Partial<Record<FlowStepKind, string>> = { TEXT: 'Type your answer', NUMBER: 'Type a number', EMAIL: 'you@example.com', PHONE: '+92 300 1234567' }

  return (
    <div className={cn(card, 'overflow-hidden')}>
      <div className="flex items-center justify-between border-b px-4 py-3">
        <p className="text-sm font-semibold">Widget preview</p>
        {step && (
          <p className="text-xs text-muted-foreground">
            {index + 1} of {steps.length}
          </p>
        )}
      </div>
      <div className="space-y-3 bg-muted/30 p-4">
        {step ? (
          <>
            <div className="max-w-[85%] rounded-2xl rounded-tl-sm bg-card px-3.5 py-2.5 text-sm shadow-xs ring-1 ring-border">
              {step.prompt}
              {!step.required && <span className="mt-1 block text-xs text-muted-foreground">Optional</span>}
            </div>
            {choices.length > 0 ? (
              <div className="flex flex-wrap justify-end gap-1.5">
                {choices.map((c) => (
                  <span key={c} className="rounded-full border border-primary/40 bg-card px-3 py-1 text-xs font-medium text-primary">
                    {c}
                  </span>
                ))}
              </div>
            ) : step.qualificationField === 'PROJECT' ? (
              <p className="text-right text-xs text-muted-foreground">No active public projects yet. The question is skipped.</p>
            ) : (
              <div className="flex items-center gap-2 rounded-full border bg-card px-3 py-2 text-sm text-muted-foreground">{placeholder[step.type] ?? 'Answer'}</div>
            )}
          </>
        ) : (
          <p className="py-6 text-center text-sm text-muted-foreground">Visitors go straight to the chat.</p>
        )}
      </div>
      {steps.length > 1 && (
        <div className="flex justify-between border-t px-4 py-2.5">
          <button type="button" className={button} disabled={index === 0} onClick={() => onPreview(steps[index - 1]!.key)}>
            Back
          </button>
          <button type="button" className={button} disabled={index === steps.length - 1} onClick={() => onPreview(steps[index + 1]!.key)}>
            Next question
          </button>
        </div>
      )}
    </div>
  )
}
