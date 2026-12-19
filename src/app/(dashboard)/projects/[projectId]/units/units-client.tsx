'use client'

import Link from 'next/link'
import { useMemo, useState, useTransition } from 'react'
import { ArrowLeft, Lock, Pencil, Plus, Search, Trash2, Undo2, BadgeCheck } from 'lucide-react'
import { toast } from 'sonner'
import {
  onCreateUnit,
  onDeleteUnit,
  onGetUnits,
  onImportUnits,
  onSearchLeadsForUnit,
  onSetUnitStatus,
  onUpdateUnit,
} from '@/actions/units'
import { CsvImport } from '@/components/imports/csv-import'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { formatMoney, pkrInWords } from '@/lib/payment-plans'
import { floorText, MAX_HOLD_DAYS, UNIT_KINDS, UNIT_STATUS_LABELS, type UnitStatus } from '@/lib/units'
import { cn } from '@/lib/utils'

type Person = { id: string; customer: { name: string | null; phone: string | null } } | null
type Unit = {
  id: string
  code: string
  kind: string
  bedrooms: number | null
  size: string | null
  floor: string | null
  block: string | null
  price: number
  status: UnitStatus
  features: string | null
  floorPlanUrl: string | null
  heldUntil: string | null
  soldAt: string | null
  heldFor: Person
  soldTo: Person
}
type Data = {
  project: { id: string; name: string; currency: string | null; status: string }
  units: Unit[]
  counts: Record<UnitStatus, number>
  canManage: boolean
}

const TEMPLATE = [
  'code,kind,bedrooms,size,floor,block,price,status,features,floor_plan',
  'B-704,Apartment,2,"1,250 sq ft",7th,Tower B,2.5 crore,available,"Corner, park facing",https://example.com/plans/b-2bed.png',
  'B-705,Apartment,3,"1,650 sq ft",7th,Tower B,32000000,sold,,',
  'P-112,Plot,,5 marla,,Block C,90 lakh,available,Near main boulevard,',
].join('\n')

const STATUS_STYLE: Record<UnitStatus, string> = {
  AVAILABLE: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300',
  ON_HOLD: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300',
  SOLD: 'bg-zinc-100 text-zinc-600 ring-zinc-500/20 dark:bg-zinc-500/10 dark:text-zinc-300',
}

const input =
  'h-9 w-full rounded-lg border bg-background px-3 text-sm shadow-xs outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20'

const ERRORS: Record<string, string> = {
  UNIT_CODE_TAKEN: 'Another unit in this project already has that code.',
  UNIT_NOT_AVAILABLE: 'Someone else has just held or sold this unit.',
  FORBIDDEN: 'Only workspace owners can change the price list.',
}
const errorText = (code: string) => ERRORS[code] ?? 'Could not save. Check the fields and try again.'

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

type Form = { code: string; kind: string; bedrooms: string; size: string; floor: string; block: string; price: string; features: string; floorPlanUrl: string }
const EMPTY: Form = { code: '', kind: 'Apartment', bedrooms: '', size: '', floor: '', block: '', price: '', features: '', floorPlanUrl: '' }

export function UnitsClient({ projectId, initial }: { projectId: string; initial: Data }) {
  const [data, setData] = useState(initial)
  const [filter, setFilter] = useState<UnitStatus | 'ALL'>('ALL')
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<{ id: string | null; form: Form } | null>(null)
  const [acting, setActing] = useState<{ unit: Unit; status: 'ON_HOLD' | 'SOLD' } | null>(null)
  const [, startTransition] = useTransition()
  const currency = data.project.currency || 'PKR'

  const refresh = async () => {
    const res = await onGetUnits(projectId)
    if (res.ok) startTransition(() => setData(JSON.parse(JSON.stringify(res.data))))
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return data.units.filter(
      (u) =>
        (filter === 'ALL' || u.status === filter) &&
        (!q || [u.code, u.block, u.kind, u.size, u.floor].some((v) => v?.toLowerCase().includes(q)))
    )
  }, [data.units, filter, query])

  const release = async (u: Unit) => {
    const before = data
    // Optimistic: the row flips at once, and rolls back if the server says no.
    setData({ ...data, units: data.units.map((x) => (x.id === u.id ? { ...x, status: 'AVAILABLE', heldFor: null, soldTo: null, heldUntil: null } : x)) })
    const res = await onSetUnitStatus(u.id, { status: 'AVAILABLE' })
    if (!res.ok) {
      setData(before)
      return toast.error(errorText(res.error))
    }
    toast.success(`${u.code} is available again.`)
    void refresh()
  }

  const remove = async (u: Unit) => {
    if (!window.confirm(`Delete ${u.code}? This cannot be undone.`)) return
    const res = await onDeleteUnit(u.id)
    if (!res.ok) return toast.error(errorText(res.error))
    void refresh()
  }

  const total = data.units.length
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/projects" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-3.5" aria-hidden /> Projects
          </Link>
          <h2 className="mt-1 text-xl font-semibold">{data.project.name}: units</h2>
          <p className="text-sm text-muted-foreground">
            The AI assistant offers buyers only available units, at these prices. Held and sold units are never offered.
          </p>
        </div>
        {data.canManage && (
          <Button className="gap-2" onClick={() => setEditing({ id: null, form: EMPTY })}>
            <Plus className="size-4" aria-hidden /> Add unit
          </Button>
        )}
      </div>

      <div className="grid grid-cols-3 gap-3 sm:max-w-xl">
        {(['AVAILABLE', 'ON_HOLD', 'SOLD'] as const).map((s) => (
          <div key={s} className="rounded-xl border bg-card p-3 shadow-xs">
            <p className="text-xs text-muted-foreground">{UNIT_STATUS_LABELS[s]}</p>
            <p className="text-2xl font-semibold tabular-nums">{data.counts[s]}</p>
          </div>
        ))}
      </div>

      {data.canManage && (
        <details className="rounded-xl border bg-card p-4 shadow-xs" open={total === 0}>
          <summary className="cursor-pointer text-sm font-semibold">Import a price list (CSV)</summary>
          <p className="mt-2 text-sm text-muted-foreground">
            One row per unit with <code>code</code> and <code>price</code> (25000000, 2.5 crore or 90 lakh). Optional: kind, bedrooms,
            size, floor, block, status (available or sold), features and floor_plan (an https link). Rows with an existing code update that unit.
          </p>
          <div className="mt-3">
            <CsvImport
              noun="units"
              template={TEMPLATE}
              templateName={`${data.project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-units.csv`}
              run={(csv, commit) => onImportUnits(projectId, csv, commit)}
              onImported={() => void refresh()}
            />
          </div>
        </details>
      )}

      <section className="overflow-hidden rounded-xl border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b p-2">
          <nav className="flex gap-1" aria-label="Show">
            {(['ALL', 'AVAILABLE', 'ON_HOLD', 'SOLD'] as const).map((s) => (
              <button
                key={s}
                onClick={() => setFilter(s)}
                aria-pressed={filter === s}
                className={cn(
                  'rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground',
                  filter === s && 'bg-muted text-foreground'
                )}
              >
                {s === 'ALL' ? `All (${total})` : `${UNIT_STATUS_LABELS[s]} (${data.counts[s]})`}
              </button>
            ))}
          </nav>
          <label className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Unit, tower, size…" aria-label="Search units" className={cn(input, 'w-56 pl-8')} />
          </label>
        </div>

        {shown.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">
            {total === 0 ? 'No units yet. Add them one by one or import your price list.' : 'No units match.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">Unit</th>
                  <th className="px-3 py-2 text-left font-medium">Type</th>
                  <th className="px-3 py-2 text-left font-medium">Size</th>
                  <th className="px-3 py-2 text-right font-medium">Price</th>
                  <th className="px-3 py-2 text-left font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((u) => {
                  const who = u.status === 'ON_HOLD' ? u.heldFor : u.status === 'SOLD' ? u.soldTo : null
                  const words = pkrInWords(u.price, currency)
                  return (
                    <tr key={u.id} className="border-t align-top">
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <div className="font-medium">{u.code}</div>
                        <div className="whitespace-nowrap text-xs text-muted-foreground">{[u.block, u.floor && floorText(u.floor)].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        {u.bedrooms ? `${u.bedrooms}-bed ` : ''}
                        {u.kind}
                        {u.features && <div className="max-w-56 truncate text-xs text-muted-foreground" title={u.features}>{u.features}</div>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">{u.size ?? '–'}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                        {formatMoney(u.price, currency)}
                        {words && <div className="text-xs text-muted-foreground">{words}</div>}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', STATUS_STYLE[u.status])}>
                          {UNIT_STATUS_LABELS[u.status]}
                        </span>
                        {(who || (u.status === 'ON_HOLD' && u.heldUntil)) && (
                          <div className="mt-1 text-xs text-muted-foreground">
                            {who && (
                              <Link href={`/leads/${who.id}`} className="hover:underline">
                                {who.customer.name ?? who.customer.phone ?? 'Buyer'}
                              </Link>
                            )}
                            {u.status === 'ON_HOLD' && u.heldUntil && ` until ${shortDate(u.heldUntil)}`}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <div className="flex justify-end gap-1">
                          {u.status === 'AVAILABLE' && (
                            <>
                              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setActing({ unit: u, status: 'ON_HOLD' })}>
                                <Lock className="size-3.5" aria-hidden /> Hold
                              </Button>
                              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setActing({ unit: u, status: 'SOLD' })}>
                                <BadgeCheck className="size-3.5" aria-hidden /> Sold
                              </Button>
                            </>
                          )}
                          {u.status === 'ON_HOLD' && (
                            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setActing({ unit: u, status: 'SOLD' })}>
                              <BadgeCheck className="size-3.5" aria-hidden /> Sold
                            </Button>
                          )}
                          {u.status !== 'AVAILABLE' && (
                            <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => void release(u)}>
                              <Undo2 className="size-3.5" aria-hidden /> Make available
                            </Button>
                          )}
                          {data.canManage && (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={`Edit ${u.code}`}
                                onClick={() =>
                                  setEditing({
                                    id: u.id,
                                    form: {
                                      code: u.code, kind: u.kind, bedrooms: u.bedrooms?.toString() ?? '', size: u.size ?? '', floor: u.floor ?? '',
                                      block: u.block ?? '', price: String(u.price), features: u.features ?? '', floorPlanUrl: u.floorPlanUrl ?? '',
                                    },
                                  })
                                }
                              >
                                <Pencil className="size-3.5" aria-hidden />
                              </Button>
                              <Button size="sm" variant="ghost" aria-label={`Delete ${u.code}`} onClick={() => void remove(u)}>
                                <Trash2 className="size-3.5" aria-hidden />
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editing && (
        <UnitDialog
          projectId={projectId}
          editing={editing}
          currency={currency}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void refresh()
          }}
        />
      )}
      {acting && (
        <StatusDialog
          projectId={projectId}
          acting={acting}
          onClose={() => setActing(null)}
          onDone={() => {
            setActing(null)
            void refresh()
          }}
        />
      )}
    </div>
  )
}

function UnitDialog({
  projectId,
  editing,
  currency,
  onClose,
  onSaved,
}: {
  projectId: string
  editing: { id: string | null; form: Form }
  currency: string
  onClose: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState(editing.form)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value })

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const payload = { ...form, bedrooms: form.bedrooms.trim() === '' ? null : Number(form.bedrooms) }
    const res = editing.id ? await onUpdateUnit(editing.id, payload) : await onCreateUnit(projectId, payload)
    setBusy(false)
    if (!res.ok) return setError(errorText(res.error))
    toast.success(editing.id ? 'Unit saved.' : `${form.code} added.`)
    onSaved()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing.id ? `Edit ${editing.form.code}` : 'Add a unit'}</DialogTitle>
          <DialogDescription>Price in {currency}. You can write 2.5 crore or 90 lakh.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="grid grid-cols-2 gap-3">
          <Field label="Unit code">
            <input required maxLength={40} value={form.code} onChange={set('code')} placeholder="B-704" className={input} />
          </Field>
          <Field label="Kind">
            <input required maxLength={40} list="unit-kinds" value={form.kind} onChange={set('kind')} className={input} />
            <datalist id="unit-kinds">
              {UNIT_KINDS.map((k) => (
                <option key={k} value={k} />
              ))}
            </datalist>
          </Field>
          <Field label="Price">
            <input required value={form.price} onChange={set('price')} placeholder="2.5 crore" className={input} />
          </Field>
          <Field label="Bedrooms">
            <input type="number" min={0} max={20} value={form.bedrooms} onChange={set('bedrooms')} className={input} />
          </Field>
          <Field label="Size">
            <input maxLength={60} value={form.size} onChange={set('size')} placeholder="1,250 sq ft or 5 marla" className={input} />
          </Field>
          <Field label="Floor">
            <input maxLength={30} value={form.floor} onChange={set('floor')} placeholder="7th" className={input} />
          </Field>
          <Field label="Tower, block or street">
            <input maxLength={60} value={form.block} onChange={set('block')} placeholder="Tower B" className={input} />
          </Field>
          <Field label="Floor plan link">
            <input type="url" maxLength={500} value={form.floorPlanUrl} onChange={set('floorPlanUrl')} placeholder="https://…" className={input} />
          </Field>
          <div className="col-span-2">
            <Field label="Features">
              <textarea maxLength={500} rows={2} value={form.features} onChange={set('features')} placeholder="Corner, park facing, servant quarter" className={cn(input, 'h-auto py-2')} />
            </Field>
          </div>
          {error && <p className="col-span-2 text-sm text-destructive">{error}</p>}
          <DialogFooter className="col-span-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : editing.id ? 'Save' : 'Add unit'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

type LeadOption = { id: string; name: string; phone: string | null; status: string }

function StatusDialog({
  projectId,
  acting,
  onClose,
  onDone,
}: {
  projectId: string
  acting: { unit: Unit; status: 'ON_HOLD' | 'SOLD' }
  onClose: () => void
  onDone: () => void
}) {
  const { unit, status } = acting
  const [query, setQuery] = useState('')
  const [leads, setLeads] = useState<LeadOption[] | null>(null)
  const [leadId, setLeadId] = useState<string | null>(unit.heldFor?.id ?? null)
  const [days, setDays] = useState(3)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const search = async (q: string) => {
    setQuery(q)
    const res = await onSearchLeadsForUnit(projectId, q)
    if (res.ok) setLeads(res.data.leads)
  }

  const submit = async () => {
    setBusy(true)
    setError(null)
    const res = await onSetUnitStatus(unit.id, status === 'ON_HOLD' ? { status, leadId, days } : { status, leadId })
    setBusy(false)
    if (!res.ok) return setError(errorText(res.error))
    const won = status === 'SOLD' && 'leadWon' in res.data && res.data.leadWon
    toast.success(status === 'ON_HOLD' ? `${unit.code} is on hold.` : `${unit.code} is sold${won ? ' and the lead is marked won' : ''}.`)
    onDone()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{status === 'ON_HOLD' ? `Hold ${unit.code}` : `Mark ${unit.code} sold`}</DialogTitle>
          <DialogDescription>
            {status === 'ON_HOLD'
              ? 'The AI stops offering it. The hold ends by itself after the days you choose.'
              : 'Pick the buyer to note it on their lead. A lead in Negotiation is marked won.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="block text-sm font-medium">
            Buyer (optional)
            <input
              value={query}
              onChange={(e) => void search(e.target.value)}
              onFocus={() => leads === null && void search('')}
              placeholder="Search by name or phone"
              className={cn(input, 'mt-1')}
            />
          </label>
          {leads && (
            <ul className="max-h-48 overflow-y-auto rounded-lg border" role="listbox" aria-label="Leads">
              {leads.length === 0 && <li className="p-3 text-sm text-muted-foreground">No open leads match.</li>}
              {leads.map((l) => (
                <li key={l.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={leadId === l.id}
                    onClick={() => setLeadId(leadId === l.id ? null : l.id)}
                    className={cn('flex w-full justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted', leadId === l.id && 'bg-primary/10')}
                  >
                    <span className="truncate">{l.name}</span>
                    <span className="text-xs text-muted-foreground">{l.phone ?? l.status.toLowerCase().replace(/_/g, ' ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {status === 'ON_HOLD' && (
            <label className="block text-sm font-medium">
              Hold for
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} className={cn(input, 'mt-1')}>
                {[1, 2, 3, 7, 14, MAX_HOLD_DAYS].map((d) => (
                  <option key={d} value={d}>
                    {d} {d === 1 ? 'day' : 'days'}
                  </option>
                ))}
              </select>
            </label>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            {busy ? 'Saving…' : status === 'ON_HOLD' ? 'Hold unit' : 'Mark sold'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      {children}
    </label>
  )
}
