'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { LeadStatus } from '@prisma/client'
import { CalendarClock, ChevronDown, ExternalLink, FileText, Globe, Home, Mail, MessageCircle, Phone, UserRound } from 'lucide-react'
import { onChangeLeadStatus, onCreateLeadFromRoom } from '@/actions/leads'
import { LEAD_STAGE_LABELS, allowedLeadTransitions } from '@/lib/lead-stages'
import type { ConversationLeadPanel } from '@/server/conversations/lead-panel'
import { cn } from '@/lib/utils'
import { dueText, shortDate } from '@/lib/chat-time'
import { LeadQualification, type QualificationView } from './lead-qualification'
import { BuyerAbroad } from '@/components/dashboard/leads/buyer-abroad'

type Question = { id: string; question: string; answered: string | null }

type Props = {
  roomId: string
  role: 'OWNER' | 'AGENT'
  panel: ConversationLeadPanel
  project: { id: string; name: string; type: string; status: string } | null
  qualification: QualificationView
  questions: Question[]
  flowCompletedAt: Date | null
  /** The website's timezone, for due times and dates. */
  timeZone: string
  /** On the lead's own page the stage, follow-ups and plans sit in the main column. */
  mode?: 'conversation' | 'lead'
}

const STAGE_TONE: Partial<Record<LeadStatus, string>> = {
  CONVERTED: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
  LOST: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300',
  NEGOTIATION: 'bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300',
}

const ROOM_STATUS: Record<string, string> = { BOT: 'AI assistant', WAITING_AGENT: 'Waiting', LIVE: 'Live', CLOSED: 'Closed' }

function Section({ title, action, children }: { title: string; action?: { label: string; href: string }; children: React.ReactNode }) {
  return (
    <section className="border-b px-4 py-4 last:border-b-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
        {action && (
          <Link href={action.href} className="text-xs font-medium text-primary hover:underline">
            {action.label}
          </Link>
        )}
      </div>
      {children}
    </section>
  )
}

/** The buyer beside the chat: who they are, where the deal stands and what to do next. */
export function LeadPanel({ roomId, role, panel, project, qualification, questions, flowCompletedAt, timeZone, mode = 'conversation' }: Props) {
  const onLeadPage = mode === 'lead'
  const router = useRouter()
  const { customer } = panel
  const [stage, setStage] = useState<LeadStatus | null>((panel.lead?.status as LeadStatus) ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = customer.name || customer.email || customer.phone || 'Anonymous visitor'
  const leadHref = `/leads/${customer.id}`
  const targets = stage ? allowedLeadTransitions(stage, role) : []
  const now = new Date()

  const move = async (to: LeadStatus) => {
    if (!panel.lead || busy) return
    let lostReason: string | null = null
    if (to === 'LOST') lostReason = window.prompt('Why was this lead lost? (optional)') || null
    const previous = stage
    setStage(to)
    setBusy(true)
    setError(null)
    const res = await onChangeLeadStatus(panel.lead.id, { status: to, note: lostReason, lostReason })
    setBusy(false)
    if (!res?.ok) {
      setStage(previous)
      setError('Could not change the stage. Try again.')
    }
  }

  const createLead = async () => {
    setBusy(true)
    setError(null)
    const res = await onCreateLeadFromRoom(roomId)
    setBusy(false)
    if (res?.ok) router.refresh()
    else setError(res && 'error' in res && res.error === 'LEAD_CONTACT_REQUIRED' ? 'Get a phone number or email first.' : 'Could not create the lead.')
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-card">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Who */}
        <div className="border-b px-4 py-4">
          <div className="flex items-start gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <UserRound className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-semibold">{name}</p>
              <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                {customer.phone && (
                  <a href={`tel:${customer.phone}`} className="flex items-center gap-1.5 hover:text-foreground">
                    <Phone className="size-3.5" aria-hidden /> {customer.phone}
                  </a>
                )}
                {customer.email && (
                  <a href={`mailto:${customer.email}`} className="flex min-w-0 items-center gap-1.5 hover:text-foreground">
                    <Mail className="size-3.5 shrink-0" aria-hidden /> <span className="truncate">{customer.email}</span>
                  </a>
                )}
                {!customer.phone && !customer.email && <p>No phone or email yet</p>}
              </div>
              <BuyerAbroad phone={customer.phone} className="mt-1.5" />
            </div>
          </div>
          {panel.lead && !onLeadPage && (
            <Link
              href={leadHref}
              className="mt-3 flex h-8 items-center justify-center gap-1.5 rounded-md border text-xs font-medium transition-colors hover:bg-muted"
            >
              Open lead <ExternalLink className="size-3.5" aria-hidden />
            </Link>
          )}
        </div>

        {/* Deal */}
        {!onLeadPage && (
        <Section title="Sales stage">
          {panel.lead && stage ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={cn('whitespace-nowrap rounded-md px-2 py-1 text-xs font-semibold', STAGE_TONE[stage] ?? 'bg-muted text-foreground')}>{LEAD_STAGE_LABELS[stage]}</span>
                {targets.length > 0 && (
                  <label className="relative shrink-0">
                    <span className="sr-only">Move to stage</span>
                    <select
                      value=""
                      disabled={busy}
                      onChange={(e) => e.target.value && void move(e.target.value as LeadStatus)}
                      className="h-8 appearance-none rounded-md border bg-background pl-2.5 pr-7 text-xs font-medium disabled:opacity-50"
                    >
                      <option value="">Move to…</option>
                      {targets.map((t) => (
                        <option key={t} value={t}>
                          {LEAD_STAGE_LABELS[t]}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  </label>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {panel.lead.ownerName ? `Owner: ${panel.lead.ownerName}` : 'No owner yet'} · lead since {shortDate(panel.lead.createdAt, timeZone)}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">This conversation isn&apos;t a lead yet.</p>
              <button
                type="button"
                onClick={() => void createLead()}
                disabled={busy}
                className="h-8 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {busy ? 'Creating…' : 'Create lead'}
              </button>
            </div>
          )}
          {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
        </Section>
        )}

        {panel.lead && (
          <>
            {!onLeadPage && (
            <Section title="Next follow-up" action={{ label: 'Add', href: `${leadHref}#follow-ups` }}>
              {panel.nextFollowUp ? (
                <div className="flex items-start gap-2 text-sm">
                  <CalendarClock
                    className={cn('mt-0.5 size-4 shrink-0', new Date(panel.nextFollowUp.dueAt) < now ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground')}
                    aria-hidden
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{panel.nextFollowUp.title}</p>
                    <p className={cn('text-xs', new Date(panel.nextFollowUp.dueAt) < now ? 'font-medium text-rose-700 dark:text-rose-400' : 'text-muted-foreground')}>
                      {new Date(panel.nextFollowUp.dueAt) < now ? 'Overdue · ' : ''}
                      {dueText(panel.nextFollowUp.dueAt, now, timeZone)}
                      {panel.openFollowUps > 1 ? ` · ${panel.openFollowUps - 1} more` : ''}
                    </p>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Nothing planned.</p>
              )}
            </Section>
            )}

            <Section title="Units" action={{ label: 'Hold a unit', href: project ? `/projects/${project.id}/units` : '/projects' }}>
              {panel.units.length > 0 ? (
                <ul className="space-y-1.5">
                  {panel.units.map((u) => (
                    <li key={u.id}>
                      <Link href={`/projects/${u.projectId}/units`} className="flex items-center gap-2 rounded-md text-sm hover:underline">
                        <Home className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">
                          <span className="font-medium">{u.code}</span> <span className="text-muted-foreground">· {u.projectName}</span>
                        </span>
                        <span
                          className={cn(
                            'shrink-0 rounded px-1.5 py-px text-[11px] font-medium',
                            u.state === 'BOUGHT' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300'
                          )}
                        >
                          {u.state === 'BOUGHT' ? 'Bought' : `Held to ${shortDate(u.heldUntil!, timeZone)}`}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">No unit held or bought.</p>
              )}
            </Section>

            {!onLeadPage && (
            <Section title="Payment plans" action={{ label: 'New plan', href: `${leadHref}#payment-plans` }}>
              {panel.plans.length > 0 ? (
                <ul className="space-y-2">
                  {panel.plans.map((p) => (
                    <li key={p.id} className="flex items-start gap-2 text-sm">
                      <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <div className="min-w-0">
                        <p className={cn('truncate font-medium', p.status === 'REVOKED' && 'text-muted-foreground line-through')}>{p.title}</p>
                        <p className="text-xs text-muted-foreground">
                          {p.status === 'REVOKED'
                            ? 'Link turned off'
                            : p.visitBookedAt
                              ? 'Visit booked from this plan'
                              : p.viewCount > 0
                                ? `Opened ${p.viewCount} ${p.viewCount === 1 ? 'time' : 'times'}, last ${shortDate(p.lastViewedAt!, timeZone)}`
                                : `Sent ${shortDate(p.createdAt, timeZone)} · not opened yet`}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">No plan sent yet.</p>
              )}
            </Section>
            )}
          </>
        )}

        <Section title="Requirements">
          <LeadQualification roomId={roomId} project={project} qualification={qualification} canEdit />
        </Section>

        <details className="group border-b">
          <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-xs font-semibold text-muted-foreground hover:text-foreground">
            Questionnaire answers {questions.length > 0 && `(${questions.length})`}
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <div className="space-y-2 px-4 pb-4">
            <p className="text-xs text-muted-foreground">{flowCompletedAt ? 'Finished the questions' : 'Did not finish the questions'}</p>
            {questions.length > 0 ? (
              questions.map((q) => (
                <div key={q.id} className="rounded-md bg-muted/60 px-2.5 py-2">
                  <p className="text-[11px] text-muted-foreground">{q.question}</p>
                  <p className="text-sm">{q.answered || 'No answer'}</p>
                </div>
              ))
            ) : (
              <p className="text-xs text-muted-foreground">No answers yet.</p>
            )}
          </div>
        </details>

        {panel.otherConversations.length > 0 && (
          <Section title={onLeadPage ? 'Earlier conversations' : 'Other conversations'}>
            <ul className="space-y-1">
              {panel.otherConversations.map((r) => {
                const Icon = r.channel === 'WHATSAPP' ? MessageCircle : Globe
                return (
                  <li key={r.id}>
                    <Link href={`/conversations/${r.id}`} className="flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted">
                      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="flex-1">{r.channel === 'WHATSAPP' ? 'WhatsApp' : 'Website chat'}</span>
                      <span className="text-xs text-muted-foreground">
                        {ROOM_STATUS[r.status] ?? r.status} · {shortDate(r.lastActivityAt, timeZone)}
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </Section>
        )}
      </div>
    </div>
  )
}
