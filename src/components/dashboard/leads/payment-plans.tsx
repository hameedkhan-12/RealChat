'use client'

import { useEffect, useMemo, useState } from 'react'
import { onGetAvailableUnits } from '@/actions/units'
import { unitTitle } from '@/lib/units'
import { toast } from 'sonner'
import { CalendarCheck, Copy, Eye, ExternalLink, FileText, MessageCircle, Plus, Trash2 } from 'lucide-react'
import { onCreatePaymentPlan, onRevokePaymentPlan } from '@/actions/payment-plans'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  FREQUENCY_LABELS,
  PLAN_FREQUENCIES,
  buildSchedule,
  formatMoney,
  pkrInWords,
  scheduleTotal,
  type InstallmentRow,
  type PlanFrequency,
} from '@/lib/payment-plans'
import { planErrorText } from '@/lib/plans'
import { cn } from '@/lib/utils'
import type { PaymentPlanSummary } from '@/server/payment-plans'

type AvailableUnit = { id: string; code: string; kind: string; bedrooms: number | null; size: string | null; floor: string | null; block: string | null; price: number; features: string | null }

type Project = { id: string; name: string; priceFrom: string | null }

const input =
  'h-9 w-full rounded-lg border bg-background px-3 text-sm shadow-xs outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20'

function ago(iso: string, now: number): string {
  const mins = Math.round((now - new Date(iso).getTime()) / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

/** A Pakistani mobile in any common form (0300…, 92300…, +92 300…) as wa.me wants it. */
export function waNumber(phone: string | null): string | null {
  if (!phone) return null
  let d = phone.replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 11 && d.startsWith('03')) d = `92${d.slice(1)}`
  return d.length >= 10 ? d : null
}

function isoDateInDays(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function Signal({ plan, now }: { plan: PaymentPlanSummary; now: number }) {
  if (plan.status === 'REVOKED') return <span className="text-xs text-muted-foreground">Withdrawn</span>
  if (!plan.lastViewedAt) return <span className="text-xs text-muted-foreground">Not opened yet</span>
  const recent = now - new Date(plan.lastViewedAt).getTime() < 60 * 60_000
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium', recent ? 'text-emerald-600 dark:text-emerald-400' : 'text-foreground')}>
      <span className="relative flex size-2">
        {recent && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60" />}
        <span className={cn('relative inline-flex size-2 rounded-full', recent ? 'bg-emerald-500' : 'bg-primary')} />
      </span>
      Opened {plan.viewCount}× · last {ago(plan.lastViewedAt, now)}
    </span>
  )
}

export function PaymentPlans({
  leadId,
  customer,
  initialPlans,
  projects,
  defaultProjectId,
  enabled,
}: {
  leadId: string
  customer: { name: string | null; phone: string | null }
  initialPlans: PaymentPlanSummary[]
  projects: Project[]
  defaultProjectId: string | null
  enabled: boolean
}) {
  const [plans, setPlans] = useState(initialPlans)
  const [open, setOpen] = useState(false)
  const [now] = useState(() => Date.now())
  const phone = waNumber(customer.phone)

  const copy = async (plan: PaymentPlanSummary) => {
    try {
      await navigator.clipboard.writeText(plan.url)
      toast.success('Link copied')
    } catch {
      toast.error('Could not copy. Select the link and copy it.')
    }
  }

  const whatsappHref = (plan: PaymentPlanSummary) => {
    const hello = customer.name ? `Assalam o Alaikum ${customer.name.split(' ')[0]}, ` : 'Assalam o Alaikum, '
    const text = `${hello}here is the payment plan for ${plan.title}: ${plan.url}`
    return `https://wa.me/${phone ?? ''}?text=${encodeURIComponent(text)}`
  }

  const withdraw = async (plan: PaymentPlanSummary) => {
    const prev = plans
    setPlans((ps) => ps.map((p) => (p.id === plan.id ? { ...p, status: 'REVOKED' } : p)))
    const res = await onRevokePaymentPlan(plan.id)
    if (!res.ok) {
      setPlans(prev)
      toast.error('Could not withdraw the link.')
    } else toast.success('Link withdrawn. It no longer opens.')
  }

  return (
    <section id="payment-plans" className="scroll-mt-4 rounded border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-xs font-bold uppercase text-muted-foreground">Payment plans</h2>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={!enabled} title={enabled ? undefined : planErrorText('PLAN_FEATURE') ?? undefined}>
          <Plus className="size-4" /> New payment plan
        </Button>
      </div>
      {!enabled && <p className="mb-3 text-xs text-muted-foreground">{planErrorText('PLAN_FEATURE')}</p>}

      {plans.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Send the buyer a personal page with the unit, price and installments. You will see here when they open it.
        </p>
      ) : (
        <ul className="space-y-2">
          {plans.map((plan) => (
            <li key={plan.id} className={cn('rounded-lg border p-3', plan.status === 'REVOKED' && 'opacity-60')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate">{plan.title}</span>
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                    {formatMoney(plan.totalPrice, plan.currency)}
                    {plan.project ? ` · ${plan.project.name}` : ''} · sent {ago(plan.createdAt, now)}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3">
                    <Signal plan={plan} now={now} />
                    {plan.visitBookedAt && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                        <CalendarCheck className="size-3.5" aria-hidden /> Booked a visit
                      </span>
                    )}
                  </div>
                </div>
                {plan.status === 'ACTIVE' && (
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="outline" onClick={() => void copy(plan)}>
                      <Copy className="size-3.5" /> Copy link
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                      <a href={whatsappHref(plan)} target="_blank" rel="noopener noreferrer">
                        <MessageCircle className="size-3.5" /> WhatsApp
                      </a>
                    </Button>
                    <Button size="sm" variant="ghost" asChild title="Preview (does not count as an open)">
                      <a href={`${plan.url}?preview=1`} target="_blank" rel="noopener noreferrer" aria-label="Preview">
                        <Eye className="size-3.5" />
                      </a>
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void withdraw(plan)} title="Withdraw link" aria-label="Withdraw link">
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <NewPlanDialog
        open={open}
        onOpenChange={setOpen}
        leadId={leadId}
        projects={projects}
        defaultProjectId={defaultProjectId}
        onCreated={(plan) => {
          setPlans((ps) => [plan, ...ps])
          setOpen(false)
          void navigator.clipboard?.writeText(plan.url).then(
            () => toast.success('Payment plan ready. Link copied.'),
            () => toast.success('Payment plan ready.')
          )
        }}
      />
    </section>
  )
}

function NewPlanDialog({
  open,
  onOpenChange,
  leadId,
  projects,
  defaultProjectId,
  onCreated,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  leadId: string
  projects: Project[]
  defaultProjectId: string | null
  onCreated: (plan: PaymentPlanSummary) => void
}) {
  const [title, setTitle] = useState('')
  const [projectId, setProjectId] = useState<string>(defaultProjectId ?? '')
  const [unitDetails, setUnitDetails] = useState('')
  const [total, setTotal] = useState('')
  const [down, setDown] = useState('20')
  const [count, setCount] = useState('36')
  const [frequency, setFrequency] = useState<PlanFrequency>('MONTHLY')
  const [possession, setPossession] = useState('10')
  const [rows, setRows] = useState<InstallmentRow[] | null>(null)
  const [note, setNote] = useState('')
  const [validUntil, setValidUntil] = useState(() => isoDateInDays(14))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<{ projectId: string; units: AvailableUnit[] } | null>(null)
  const units = loaded && loaded.projectId === projectId ? loaded.units : []

  // A project with a unit list offers its free units, so the plan starts from the real price.
  useEffect(() => {
    if (!open || !projectId) return
    let live = true
    void onGetAvailableUnits(projectId).then((res) => {
      if (live) setLoaded({ projectId, units: res.ok ? res.data.units : [] })
    })
    return () => {
      live = false
    }
  }, [open, projectId])

  const pickUnit = (id: string) => {
    const u = units.find((x) => x.id === id)
    if (!u) return
    setTitle(unitTitle(u).slice(0, 120))
    setUnitDetails([u.size, u.bedrooms ? `${u.bedrooms} bedrooms` : null, u.features].filter(Boolean).join(' · ').slice(0, 500))
    setTotal(String(u.price))
    setRows(null)
  }

  const totalNum = Number(total.replace(/[^\d]/g, '')) || 0
  // Generated from the builder until the agent edits a row by hand.
  const generated = useMemo(
    () =>
      buildSchedule({
        totalPrice: totalNum,
        downPaymentPct: Number(down) || 0,
        possessionPct: Number(possession) || 0,
        installments: Number(count) || 0,
        frequency,
      }),
    [totalNum, down, possession, count, frequency]
  )
  const schedule = rows ?? generated
  const sum = scheduleTotal(schedule)
  const words = pkrInWords(totalNum)

  const editRow = (i: number, patch: Partial<InstallmentRow>) =>
    setRows(schedule.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const res = await onCreatePaymentPlan(leadId, {
      title,
      projectId: projectId || null,
      unitDetails,
      totalPrice: totalNum,
      installments: schedule,
      note,
      validUntil: validUntil || null,
    })
    setSaving(false)
    if (!res.ok) {
      setError(
        planErrorText(res.error) ||
          ('issues' in res && res.issues?.[0]?.message) ||
          'Could not create the payment plan.'
      )
      return
    }
    onCreated(res.data)
    setTitle('')
    setUnitDetails('')
    setTotal('')
    setRows(null)
    setNote('')
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New payment plan</DialogTitle>
          <DialogDescription>The buyer gets a personal link. You will see each time they open it.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm sm:col-span-2">
              <span className="mb-1 block font-medium">Unit</span>
              <input required minLength={2} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="2-bed apartment, Tower B, 7th floor" className={input} />
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium">Project</span>
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={input}>
                <option value="">No project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {units.length > 0 && (
              <label className="text-sm sm:col-span-2">
                <span className="mb-1 block font-medium">Start from an available unit</span>
                <select defaultValue="" onChange={(e) => pickUnit(e.target.value)} className={input} aria-label="Available unit">
                  <option value="" disabled>
                    {units.length} available, choose one to fill in the unit and price
                  </option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {unitTitle(u)}: {formatMoney(u.price)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="text-sm">
              <span className="mb-1 block font-medium">Total price (PKR)</span>
              <input required inputMode="numeric" value={total ? Number(totalNum).toLocaleString('en-US') : ''} onChange={(e) => { setTotal(e.target.value); setRows(null) }} placeholder="25,000,000" className={cn(input, 'tabular-nums')} />
              {words && <span className="mt-1 block text-xs text-muted-foreground">{words}</span>}
            </label>
            <label className="text-sm sm:col-span-2">
              <span className="mb-1 block font-medium">Details <span className="font-normal text-muted-foreground">(optional)</span></span>
              <textarea value={unitDetails} onChange={(e) => setUnitDetails(e.target.value)} rows={2} maxLength={500} placeholder="1,250 sq ft · 2 bedrooms · corner unit · park facing" className={cn(input, 'h-auto py-2')} />
            </label>
          </div>

          <fieldset className="rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">Schedule</legend>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label className="text-xs">
                <span className="mb-1 block text-muted-foreground">Down payment %</span>
                <input type="number" min={0} max={100} value={down} onChange={(e) => { setDown(e.target.value); setRows(null) }} className={input} />
              </label>
              <label className="text-xs">
                <span className="mb-1 block text-muted-foreground">Installments</span>
                <input type="number" min={0} max={240} value={count} onChange={(e) => { setCount(e.target.value); setRows(null) }} className={input} />
              </label>
              <label className="text-xs">
                <span className="mb-1 block text-muted-foreground">Every</span>
                <select value={frequency} onChange={(e) => { setFrequency(e.target.value as PlanFrequency); setRows(null) }} className={input}>
                  {PLAN_FREQUENCIES.map((f) => (
                    <option key={f} value={f}>
                      {FREQUENCY_LABELS[f].months === 1 ? 'Month' : `${FREQUENCY_LABELS[f].months} months`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                <span className="mb-1 block text-muted-foreground">On possession %</span>
                <input type="number" min={0} max={100} value={possession} onChange={(e) => { setPossession(e.target.value); setRows(null) }} className={input} />
              </label>
            </div>

            {schedule.length > 0 && (
              <table className="mt-3 w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="pb-1 font-medium">Payment</th>
                    <th className="pb-1 font-medium">When</th>
                    <th className="pb-1 text-right font-medium">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {schedule.map((r, i) => (
                    <tr key={i} className="border-t">
                      <td className="py-1.5 pr-2">
                        <input aria-label="Payment name" value={r.label} onChange={(e) => editRow(i, { label: e.target.value })} className="w-full bg-transparent outline-none" />
                      </td>
                      <td className="py-1.5 pr-2">
                        <input aria-label="When" value={r.due} onChange={(e) => editRow(i, { due: e.target.value })} className="w-full bg-transparent text-muted-foreground outline-none" />
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {r.count > 1 && <span className="text-muted-foreground">{r.count} × </span>}
                        <input
                          aria-label="Amount"
                          inputMode="numeric"
                          value={r.amount.toLocaleString('en-US')}
                          onChange={(e) => editRow(i, { amount: Number(e.target.value.replace(/[^\d]/g, '')) || 0 })}
                          className="w-28 bg-transparent text-right outline-none"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t font-medium">
                    <td colSpan={2} className="pt-1.5">Total</td>
                    <td className={cn('pt-1.5 text-right tabular-nums', sum !== totalNum && 'text-destructive')}>{formatMoney(sum)}</td>
                  </tr>
                </tfoot>
              </table>
            )}
            {sum !== totalNum && totalNum > 0 && (
              <p className="mt-2 text-xs text-destructive">
                The payments add up to {formatMoney(sum)}, {formatMoney(Math.abs(totalNum - sum))} {sum > totalNum ? 'more' : 'less'} than the price.
              </p>
            )}
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm sm:col-span-2">
              <span className="mb-1 block font-medium">Message to the buyer <span className="font-normal text-muted-foreground">(optional)</span></span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000} placeholder="As discussed, this price holds until the end of the month." className={cn(input, 'h-auto py-2')} />
            </label>
            <label className="text-sm">
              <span className="mb-1 block font-medium">Offer valid until</span>
              <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} className={input} />
            </label>
          </div>

          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !title.trim() || totalNum <= 0 || sum !== totalNum}>
              {saving ? 'Creating…' : 'Create link'}
              {!saving && <ExternalLink className="size-4" />}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
