'use client'

import Link from 'next/link'
import { useState, useTransition } from 'react'
import { ArrowLeft, Check, Copy, ExternalLink, FileCheck2, Globe, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  onCreateProjectApproval,
  onDeleteProjectApproval,
  onSetProjectPage,
  onUpdateProjectApproval,
} from '@/actions/project-approvals'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  APPROVAL_AUTHORITIES,
  APPROVAL_TITLES,
  issuedLabel,
  MAX_APPROVALS,
  type ApprovalRow,
} from '@/lib/project-approvals'

type Data = {
  project: { id: string; name: string; status: string; isPublic: boolean }
  pageUrl: string | null
  approvals: ApprovalRow[]
  canManage: boolean
}

type Form = { title: string; authority: string; reference: string; issuedOn: string; documentUrl: string; verifyUrl: string }
const EMPTY: Form = { title: '', authority: '', reference: '', issuedOn: '', documentUrl: '', verifyUrl: '' }
const toForm = (a: ApprovalRow): Form => ({
  title: a.title,
  authority: a.authority,
  reference: a.reference ?? '',
  issuedOn: a.issuedOn ?? '',
  documentUrl: a.documentUrl ?? '',
  verifyUrl: a.verifyUrl ?? '',
})

const input =
  'h-9 w-full rounded-md border bg-background px-3 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20'

function errorText(res: { ok: false; error: string; issues?: { path: string; message: string }[] }) {
  if (res.issues?.length) return res.issues[0]!.message
  if (res.error === 'TOO_MANY_APPROVALS') return `A project can list up to ${MAX_APPROVALS} documents.`
  if (res.error === 'FORBIDDEN') return 'Only an owner can change approvals.'
  return 'Could not save. Please try again.'
}

export function ApprovalsClient({ projectId, initial }: { projectId: string; initial: Data }) {
  const [approvals, setApprovals] = useState(initial.approvals)
  const [pageUrl, setPageUrl] = useState(initial.pageUrl)
  const [editing, setEditing] = useState<{ id: string | null; form: Form } | null>(null)
  const [deleting, setDeleting] = useState<ApprovalRow | null>(null)
  const [pending, startTransition] = useTransition()
  const [copied, setCopied] = useState(false)
  const { project, canManage } = initial
  const live = project.status === 'ACTIVE' && project.isPublic

  const save = () => {
    if (!editing) return
    const { id, form } = editing
    startTransition(async () => {
      const res = id ? await onUpdateProjectApproval(id, form) : await onCreateProjectApproval(projectId, form)
      if (!res.ok) return void toast.error(errorText(res))
      setApprovals((list) => (id ? list.map((a) => (a.id === id ? res.data : a)) : [...list, res.data]))
      setEditing(null)
      toast.success(id ? 'Saved' : 'Added. Buyers see it on the project page and the AI can mention it.')
    })
  }

  const remove = (a: ApprovalRow) =>
    startTransition(async () => {
      const res = await onDeleteProjectApproval(a.id)
      if (!res.ok) return void toast.error(errorText(res))
      setApprovals((list) => list.filter((x) => x.id !== a.id))
      setDeleting(null)
    })

  const togglePage = (enabled: boolean) =>
    startTransition(async () => {
      const res = await onSetProjectPage(projectId, enabled)
      if (!res.ok) return void toast.error(errorText(res))
      setPageUrl(res.data.pageUrl)
      toast.success(enabled ? 'Project page is on. Share the link with buyers.' : 'Project page is off. The old link no longer works.')
    })

  const copy = async () => {
    if (!pageUrl) return
    try {
      await navigator.clipboard.writeText(pageUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Could not copy. Select the link and copy it instead.')
    }
  }

  const set = (k: keyof Form, v: string) => setEditing((e) => (e ? { ...e, form: { ...e.form, [k]: v } } : e))

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/projects" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-3.5" aria-hidden /> Projects
          </Link>
          <h2 className="mt-1 text-xl font-semibold">{project.name}: approvals</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Buyers abroad can&apos;t visit the office to check papers, and fraud is their first worry. List the project&apos;s approvals with a
            reference number and a link to the authority&apos;s own page, so they can check them themselves.
          </p>
        </div>
        {canManage && approvals.length < MAX_APPROVALS && (
          <Button className="gap-2" onClick={() => setEditing({ id: null, form: EMPTY })}>
            <Plus className="size-4" aria-hidden /> Add approval
          </Button>
        )}
      </div>

      <section className="rounded-xl border bg-card p-4 shadow-xs">
        <div className="flex flex-wrap items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Globe className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold">Project page for buyers</h3>
            <p className="text-sm text-muted-foreground">
              One link with the project&apos;s details, free units, starting price and these approvals. Send it on WhatsApp to buyers abroad.
              The AI shares it too.
            </p>
            {pageUrl && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <code className="max-w-full truncate rounded-md bg-muted px-2 py-1 text-xs">{pageUrl}</code>
                <Button type="button" size="sm" variant="outline" className="h-7 gap-1.5" onClick={() => void copy()}>
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? 'Copied' : 'Copy'}
                </Button>
                <a href={pageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                  Open <ExternalLink className="size-3" />
                </a>
              </div>
            )}
            {pageUrl && !live && (
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">The project isn&apos;t live and public, so the link shows nothing until it is.</p>
            )}
          </div>
          {canManage && (
            <Button type="button" size="sm" variant={pageUrl ? 'outline' : 'default'} disabled={pending} onClick={() => togglePage(!pageUrl)}>
              {pageUrl ? 'Turn off' : 'Turn on'}
            </Button>
          )}
        </div>
      </section>

      {approvals.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-card px-6 py-10 text-center">
          <ShieldCheck className="size-8 text-muted-foreground" aria-hidden />
          <p className="font-medium">No approvals listed yet</p>
          <p className="max-w-md text-sm text-muted-foreground">
            Add the NOC and plan approvals with their reference numbers. Until then, the AI tells buyers to ask the team about approvals.
          </p>
        </div>
      ) : (
        <ul className="divide-y rounded-xl border bg-card shadow-xs">
          {approvals.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
              <FileCheck2 className="mt-0.5 size-5 shrink-0 text-emerald-600" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {a.title} <span className="font-normal text-muted-foreground">· {a.authority}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {[a.reference && `Ref. ${a.reference}`, a.issuedOn && `Issued ${issuedLabel(a.issuedOn)}`].filter(Boolean).join(' · ') || 'No reference number'}
                </p>
                <div className="mt-1 flex flex-wrap gap-3 text-xs">
                  {a.documentUrl && (
                    <a href={a.documentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                      Document <ExternalLink className="size-3" />
                    </a>
                  )}
                  {a.verifyUrl ? (
                    <a href={a.verifyUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                      Check with {a.authority} <ExternalLink className="size-3" />
                    </a>
                  ) : (
                    <span className="text-muted-foreground">No link to check it yet</span>
                  )}
                </div>
              </div>
              {canManage && (
                <div className="flex gap-1">
                  <button type="button" onClick={() => setEditing({ id: a.id, form: toForm(a) })} className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Edit ${a.title}`}>
                    <Pencil className="size-4" />
                  </button>
                  <button type="button" onClick={() => setDeleting(a)} className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Delete ${a.title}`}>
                    <Trash2 className="size-4" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog open={!!editing} onOpenChange={(o) => !o && !pending && setEditing(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing?.id ? 'Edit approval' : 'Add approval'}</DialogTitle>
            <DialogDescription>Only list what you can show. Buyers and their lawyers will check it.</DialogDescription>
          </DialogHeader>
          {editing && (
            <form
              id="approval-form"
              className="grid gap-3 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault()
                save()
              }}
            >
              <label className="text-sm">
                <span className="mb-1 block font-medium">Document</span>
                <input required list="approval-titles" className={input} value={editing.form.title} onChange={(e) => set('title', e.target.value)} placeholder="NOC" />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium">Issued by</span>
                <input required list="approval-authorities" className={input} value={editing.form.authority} onChange={(e) => set('authority', e.target.value)} placeholder="LDA" />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium">Reference number</span>
                <input className={input} value={editing.form.reference} onChange={(e) => set('reference', e.target.value)} placeholder="LDA/TP/2024/118" />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium">Issued on</span>
                <input type="date" className={input} value={editing.form.issuedOn} onChange={(e) => set('issuedOn', e.target.value)} />
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="mb-1 block font-medium">Where buyers can check it</span>
                <input type="url" className={input} value={editing.form.verifyUrl} onChange={(e) => set('verifyUrl', e.target.value)} placeholder="https://… the authority's list of approved schemes" />
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="mb-1 block font-medium">Copy of the document <span className="font-normal text-muted-foreground">(optional)</span></span>
                <input type="url" className={input} value={editing.form.documentUrl} onChange={(e) => set('documentUrl', e.target.value)} placeholder="https://… a PDF or image link" />
              </label>
              <datalist id="approval-titles">{APPROVAL_TITLES.map((t) => <option key={t} value={t} />)}</datalist>
              <datalist id="approval-authorities">{APPROVAL_AUTHORITIES.map((t) => <option key={t} value={t} />)}</datalist>
            </form>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditing(null)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="approval-form" disabled={pending}>
              {editing?.id ? 'Save' : 'Add'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleting} onOpenChange={(o) => !o && !pending && setDeleting(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete {deleting?.title}?</DialogTitle>
            <DialogDescription>It disappears from the project page and the AI stops mentioning it.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleting(null)} disabled={pending}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={pending} onClick={() => deleting && remove(deleting)}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
