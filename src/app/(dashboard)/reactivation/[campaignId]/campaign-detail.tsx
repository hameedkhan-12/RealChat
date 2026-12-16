'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Download, Pause, Play, Upload, Users } from 'lucide-react'
import {
  onAddQuietLeads,
  onImportOldLeads,
  onPauseReactivation,
  onSetReactivationOutcome,
  onStartReactivation,
  onUpdateReactivationSettings,
} from '@/actions/reactivation'
import { Button } from '@/components/ui/button'
import { SKIP_REASON_LABELS, TARGET_STATUS_LABELS, VARIABLE_SOURCES, defaultSource, resolveVariable } from '@/lib/reactivation'
import { cn } from '@/lib/utils'
import { CAMPAIGN_STATUS } from '../campaign-list'

type Template = {
  id: string
  name: string
  language: string
  category: string
  body: string
  needs: { header: { kind: string }; body: string[]; buttons: unknown[] }
}

type Target = {
  id: string
  status: string
  reason: string | null
  sentAt: string | null
  repliedAt: string | null
  lead: { id: string; status: string; customerId: string; customer: { name: string | null; phone: string | null }; project: { name: string } | null }
}

type Data = {
  campaign: { id: string; name: string; status: string; dailyLimit: number; variables: Record<string, string>; templateId: string | null; lastSentAt: string | null }
  counts: Partial<Record<string, number>>
  companyName: string
  visitsBooked: number
  targets: Target[]
  templates: Template[]
  problems: string[]
}

const input =
  'h-9 w-full rounded-lg border bg-background px-3 text-sm shadow-xs outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20'

const SAMPLE_CSV = 'name,phone,email,project,notes,last_contacted\nAli Raza,0300 1234567,,Skyline Heights,Wanted 2 bed; budget 2 crore,15/03/2024\n'

const FILTERS: { value: string | null; label: string }[] = [
  { value: null, label: 'Everyone' },
  { value: 'REPLIED', label: 'Replied' },
  { value: 'INTERESTED', label: 'Still looking' },
  { value: 'SENT', label: 'No reply yet' },
  { value: 'QUEUED', label: 'Waiting' },
  { value: 'OPTED_OUT', label: 'Asked to stop' },
  { value: 'SKIPPED', label: 'Skipped' },
  { value: 'FAILED', label: 'Failed' },
]

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'good' | 'warn' }) {
  return (
    <div className="rounded-xl border bg-card px-4 py-3 shadow-xs">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn('mt-1 text-2xl font-semibold tabular-nums', tone === 'good' && 'text-emerald-600 dark:text-emerald-400', tone === 'warn' && 'text-amber-600 dark:text-amber-400')}>
        {value}
      </p>
    </div>
  )
}

export function CampaignDetail({ data, filter }: { data: Data; filter: string | null }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const { campaign, counts } = data
  const n = (...keys: string[]) => keys.reduce((s, k) => s + (counts[k] ?? 0), 0)
  const refresh = () => startTransition(() => router.refresh())
  const editable = campaign.status !== 'COMPLETED'

  // Message settings
  const [templateId, setTemplateId] = useState(campaign.templateId ?? '')
  const template = data.templates.find((t) => t.id === templateId) ?? null
  const [variables, setVariables] = useState<Record<string, string>>(campaign.variables ?? {})
  const [dailyLimit, setDailyLimit] = useState(String(campaign.dailyLimit))
  const sourceOf = (v: string) => variables[v] ?? defaultSource(v)
  const preview = useMemo(() => {
    if (!template) return ''
    const ctx = { customerName: 'Ali Raza', companyName: data.companyName, projectName: null }
    return template.body.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, v: string) => resolveVariable(variables[v] ?? defaultSource(v), ctx))
  }, [template, variables, data.companyName])

  const saveSettings = async () => {
    const res = await onUpdateReactivationSettings(campaign.id, {
      templateId: templateId || null,
      variables: Object.fromEntries((template?.needs.body ?? []).map((v) => [v, sourceOf(v)])),
      dailyLimit: Math.max(1, Math.min(1000, Number(dailyLimit) || 50)),
    })
    if (!res.ok) return toast.error('Could not save the message settings.')
    toast.success('Saved')
    refresh()
  }

  // Adding leads
  const [importing, setImporting] = useState(false)
  const [report, setReport] = useState<string | null>(null)
  const [quietDays, setQuietDays] = useState('90')

  const importFile = async (file: File) => {
    if (file.size > 2_000_000) return toast.error('The file is over 2 MB.')
    setImporting(true)
    setReport(null)
    const res = await onImportOldLeads(campaign.id, await file.text())
    setImporting(false)
    if (!res.ok) {
      const msg: Record<string, string> = {
        MISSING_PHONE_COLUMN: 'The file needs a "phone" column.',
        TOO_MANY_ROWS: 'At most 2,000 rows per file.',
        FILE_TOO_LARGE: 'The file is over 2 MB.',
      }
      return toast.error(msg[res.error] ?? 'Could not import the file.')
    }
    const r = res.data
    const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
    const parts = [`${r.created} new`, `${r.existing} already here`]
    if (r.duplicates) parts.push(plural(r.duplicates, 'repeated number', 'repeated numbers'))
    if (r.errors.length) {
      const where = r.errors.slice(0, 3).map((e) => `row ${e.row}: ${e.message.replace(/\.$/, '').toLowerCase()}`).join('; ')
      parts.push(`${plural(r.errors.length, 'row', 'rows')} skipped (${where}${r.errors.length > 3 ? '…' : ''})`)
    }
    setReport(`Read ${plural(r.total, 'row', 'rows')}: ${parts.join(', ')}.`)
    refresh()
  }

  const addQuiet = async () => {
    const res = await onAddQuietLeads(campaign.id, Number(quietDays))
    if (!res.ok) return toast.error('Could not add leads.')
    toast.success(res.data.added ? `Added ${res.data.added} quiet leads` : 'No new quiet leads to add')
    refresh()
  }

  const start = async () => {
    const res = await onStartReactivation(campaign.id)
    if (!res.ok) return toast.error(res.error === 'CAMPAIGN_NOT_READY' ? 'Fix the items above first.' : 'Could not start.')
    toast.success('Started. Messages go out in office hours, a few at a time.')
    refresh()
  }
  const pause = async () => {
    const res = await onPauseReactivation(campaign.id)
    if (!res.ok) return toast.error('Could not pause.')
    refresh()
  }
  const outcome = async (t: Target, value: 'INTERESTED' | 'NOT_INTERESTED') => {
    const res = await onSetReactivationOutcome(t.id, value)
    if (!res.ok) return toast.error('Could not save.')
    refresh()
  }

  const status = CAMPAIGN_STATUS[campaign.status] ?? CAMPAIGN_STATUS.DRAFT!
  const filterHref = (v: string | null) => (v ? `?show=${v}` : '?')

  return (
    <div className={cn('space-y-6', pending && 'opacity-80 transition-opacity')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-xl font-semibold">{campaign.name}</h2>
          <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', status.className)}>{status.label}</span>
        </div>
        {campaign.status === 'RUNNING' ? (
          <Button className="gap-2" variant="outline" onClick={() => void pause()}>
            <Pause className="size-4" /> Pause
          </Button>
        ) : editable ? (
          <Button className="gap-2" onClick={() => void start()} disabled={data.problems.length > 0}>
            <Play className="size-4" /> {campaign.status === 'PAUSED' ? 'Resume' : 'Start sending'}
          </Button>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <Stat label="Waiting to send" value={n('QUEUED')} />
        <Stat label="Messaged" value={n('SENT', 'REPLIED', 'INTERESTED', 'NOT_INTERESTED', 'OPTED_OUT')} />
        <Stat label="Replied" value={n('REPLIED', 'INTERESTED', 'NOT_INTERESTED')} tone="good" />
        <Stat label="Still looking" value={n('INTERESTED')} tone="good" />
        <Stat label="Visits booked" value={data.visitsBooked} tone="good" />
        <Stat label="Asked to stop" value={n('OPTED_OUT')} tone="warn" />
      </div>

      {editable && data.problems.length > 0 && (
        <div className="flex gap-3 rounded-xl border border-amber-300/60 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-400/30 dark:bg-amber-500/10 dark:text-amber-200" role="status">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div>
            <p className="font-medium">Before you can start</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {data.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {editable && (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-xl border bg-card p-5 shadow-xs">
            <h3 className="font-semibold">1. Add leads</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              A CSV with a <code>phone</code> column; <code>name</code>, <code>email</code>, <code>project</code>, <code>notes</code> and{' '}
              <code>last_contacted</code> are optional. Numbers like 0300 1234567 are fine. People already in RealChat are matched by number.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className={cn('inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground shadow-xs hover:bg-primary/90', importing && 'pointer-events-none opacity-60')}>
                <Upload className="size-4" aria-hidden />
                {importing ? 'Importing…' : 'Import CSV'}
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void importFile(f)
                  }}
                />
              </label>
              <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(SAMPLE_CSV)}`} download="old-leads-sample.csv" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
                <Download className="size-3.5" aria-hidden /> Sample file
              </a>
            </div>
            {report && <p className="mt-2 text-sm text-muted-foreground">{report}</p>}
            <div className="mt-4 border-t pt-4">
              <p className="text-sm font-medium">Or add leads that went quiet here</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select value={quietDays} onChange={(e) => setQuietDays(e.target.value)} className={cn(input, 'w-auto')} aria-label="Quiet for">
                  {[30, 60, 90, 180, 365].map((d) => (
                    <option key={d} value={d}>
                      No reply for {d} days
                    </option>
                  ))}
                </select>
                <Button className="gap-2" variant="outline" onClick={() => void addQuiet()}>
                  <Users className="size-4" /> Add them
                </Button>
              </div>
            </div>
          </section>

          <section className="rounded-xl border bg-card p-5 shadow-xs">
            <h3 className="font-semibold">2. The message</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              WhatsApp only allows an approved template for the first message. Create one in Meta (Marketing), e.g. “Assalam o Alaikum {'{{1}}'},
              this is {'{{2}}'}. You asked us about {'{{3}}'} some time ago. Are you still looking for a property? Reply STOP if you would
              rather not hear from us.”
            </p>
            <label className="mt-3 block text-sm">
              <span className="mb-1 block font-medium">Template</span>
              <select value={templateId} onChange={(e) => setTemplateId(e.target.value)} className={input}>
                <option value="">Choose an approved template</option>
                {data.templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.language}, {t.category.toLowerCase()})
                  </option>
                ))}
              </select>
            </label>
            {template && template.needs.body.length > 0 && (
              <div className="mt-3 space-y-2">
                {template.needs.body.map((v) => {
                  const src = sourceOf(v)
                  const fixed = src.startsWith('text:')
                  return (
                    <div key={v} className="grid grid-cols-[4rem_1fr] items-center gap-2 text-sm">
                      <span className="font-mono text-xs text-muted-foreground">{`{{${v}}}`}</span>
                      <div className="flex gap-2">
                        <select
                          value={fixed ? 'text' : src}
                          onChange={(e) => setVariables((p) => ({ ...p, [v]: e.target.value === 'text' ? 'text:' : e.target.value }))}
                          className={cn(input, fixed ? 'w-40' : '')}
                          aria-label={`Value for ${v}`}
                        >
                          {Object.entries(VARIABLE_SOURCES).map(([k, label]) => (
                            <option key={k} value={k}>
                              {label}
                            </option>
                          ))}
                          <option value="text">Fixed text</option>
                        </select>
                        {fixed && (
                          <input value={src.slice(5)} onChange={(e) => setVariables((p) => ({ ...p, [v]: `text:${e.target.value}` }))} className={input} aria-label={`Text for ${v}`} />
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            {preview && (
              <div className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-950 ring-1 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-100 dark:ring-emerald-400/20">
                <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-emerald-700 dark:text-emerald-300">Preview</p>
                <p className="whitespace-pre-line">{preview}</p>
              </div>
            )}
            <label className="mt-3 block text-sm">
              <span className="mb-1 block font-medium">Messages per day</span>
              <input type="number" min={1} max={1000} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} className={cn(input, 'w-32')} />
              <span className="mt-1 block text-xs text-muted-foreground">
                Sent between 10 am and 8 pm, a few each minute. Start low (50) on a new number: Meta limits and rates numbers by how people respond.
              </span>
            </label>
            <Button className="mt-4" variant="outline" onClick={() => void saveSettings()}>
              Save message settings
            </Button>
          </section>
        </div>
      )}

      <section className="overflow-hidden rounded-xl border bg-card shadow-xs">
        <nav className="flex gap-1 overflow-x-auto border-b p-2" aria-label="Show">
          {FILTERS.map((f) => (
            <Link
              key={f.label}
              href={filterHref(f.value)}
              className={cn('whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium', filter === f.value || (!filter && !f.value) ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')}
            >
              {f.label}
            </Link>
          ))}
        </nav>
        {data.targets.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-muted-foreground">No one here yet.</p>
        ) : (
          <ul className="divide-y">
            {data.targets.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <Link href={`/leads/${t.lead.customerId}`} className="font-medium hover:underline">
                    {t.lead.customer.name || t.lead.customer.phone || 'Unknown'}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {[t.lead.customer.phone, t.lead.project?.name].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right text-xs">
                    <p className="font-medium">{TARGET_STATUS_LABELS[t.status] ?? t.status}</p>
                    <p className="text-muted-foreground">
                      {t.status === 'SKIPPED' || t.status === 'FAILED'
                        ? (t.reason && (SKIP_REASON_LABELS[t.reason] ?? t.reason.replace(/^SEND_FAILED:/, 'WhatsApp said: ')))
                        : t.repliedAt
                          ? `Replied ${fmt(t.repliedAt)}`
                          : fmt(t.sentAt)}
                    </p>
                  </div>
                  {['REPLIED', 'SENT'].includes(t.status) && (
                    <div className="flex gap-1">
                      <Button size="sm" variant="outline" onClick={() => void outcome(t, 'INTERESTED')}>
                        Still looking
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void outcome(t, 'NOT_INTERESTED')}>
                        Not interested
                      </Button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
