'use client'

import { useState } from 'react'
import { Check, Clock, CreditCard, Loader2, PauseCircle, Sparkles, X } from 'lucide-react'
import { toast } from 'sonner'
import { onRequestPlan } from '@/actions/billing'
import { Button } from '@/components/ui/button'
import {
  FEATURE_LABELS,
  LIMIT_LABELS,
  PAID_PLANS,
  PLANS,
  formatPkr,
  type FeatureKey,
  type LimitKey,
  type PlanLimits,
  type PlanState,
  type PlanTier,
} from '@/lib/plans'
import { cn } from '@/lib/utils'

type Billing = {
  workspace: { id: string; name: string }
  state: PlanState
  usage: PlanLimits
  pendingRequest: { id: string; plan: PlanTier; createdAt: Date } | null
  canManage: boolean
}

const LIMIT_ORDER: LimitKey[] = ['aiReplies', 'websites', 'seats', 'whatsappNumbers']
const FEATURE_ORDER: FeatureKey[] = ['aiAgent', 'followUps', 'paymentPlans', 'crmWebhooks']
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const num = (n: number) => n.toLocaleString('en-US')

const LIMIT_LINES: Record<LimitKey, [string, string]> = {
  aiReplies: ['AI reply a month', 'AI replies a month'],
  websites: ['website', 'websites'],
  seats: ['team member', 'team members'],
  whatsappNumbers: ['WhatsApp number', 'WhatsApp numbers'],
}
const limitLine = (key: LimitKey, n: number) => `${num(n)} ${LIMIT_LINES[key][n === 1 ? 0 : 1]}`

function statusLine(state: PlanState): { text: string; tone: 'ok' | 'warn' | 'bad' } {
  if (state.lapsed) {
    return {
      text: state.status === 'CANCELED' ? 'Cancelled. Paid features are paused.' : 'Your free trial has ended. Paid features are paused.',
      tone: 'bad',
    }
  }
  if (state.status === 'TRIALING') {
    return state.trialDaysLeft
      ? { text: `${state.trialDaysLeft} ${state.trialDaysLeft === 1 ? 'day' : 'days'} left in your free trial.`, tone: state.trialDaysLeft <= 3 ? 'warn' : 'ok' }
      : { text: 'Free trial.', tone: 'ok' }
  }
  if (state.status === 'PAST_DUE') return { text: 'Payment is overdue. Pay soon to keep your plan.', tone: 'warn' }
  return {
    text: state.currentPeriodEnd ? `Active, paid until ${dateFmt.format(new Date(state.currentPeriodEnd))}.` : 'Active.',
    tone: 'ok',
  }
}

export function BillingClient({ domainId, initial }: { domainId: string; initial: Billing }) {
  const [pending, setPending] = useState(initial.pendingRequest)
  const [busy, setBusy] = useState<PlanTier | null>(null)
  const { state, usage, canManage } = initial
  const plan = state.plan
  const status = statusLine(state)
  const currentTier = state.lapsed ? null : state.tier

  const request = async (tier: PlanTier) => {
    setBusy(tier)
    const res = await onRequestPlan(domainId, { plan: tier })
    setBusy(null)
    if (res.ok) {
      setPending(res.data.request)
      toast.success(`Request sent. We will contact you to arrange payment for ${PLANS[tier].name}.`)
    } else {
      toast.error(res.error === 'RATE_LIMITED' ? 'Too many requests. Try again later.' : 'Could not send the request. Try again.')
    }
  }

  return (
    <div className="space-y-8">
      {/* Current plan */}
      <section aria-labelledby="current-plan" className="rounded-2xl border bg-card p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span
              className={cn(
                'flex size-11 shrink-0 items-center justify-center rounded-xl',
                status.tone === 'bad' ? 'bg-destructive/10 text-destructive' : 'bg-primary/10 text-primary'
              )}
            >
              {state.lapsed ? <PauseCircle className="size-5" aria-hidden /> : <CreditCard className="size-5" aria-hidden />}
            </span>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{initial.workspace.name}</p>
              <h2 id="current-plan" className="text-xl font-semibold tracking-tight">
                {state.lapsed ? PLANS[state.tier].name : plan.name} plan
              </h2>
              <p
                className={cn(
                  'mt-0.5 text-sm',
                  status.tone === 'bad' && 'text-destructive',
                  status.tone === 'warn' && 'text-amber-600 dark:text-amber-400',
                  status.tone === 'ok' && 'text-muted-foreground'
                )}
              >
                {status.text}
              </p>
            </div>
          </div>
          {pending && (
            <p className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
              <Clock className="size-4 text-muted-foreground" aria-hidden />
              {PLANS[pending.plan].name} requested on {dateFmt.format(new Date(pending.createdAt))}. We will be in touch.
            </p>
          )}
        </div>

        <dl className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {LIMIT_ORDER.map((key) => {
            const max = plan.limits[key]
            const used = usage[key]
            const pct = max > 0 ? Math.min(100, Math.round((used / max) * 100)) : used > 0 ? 100 : 0
            return (
              <div key={key} className="rounded-xl border p-4">
                <dt className="text-xs font-medium text-muted-foreground">{LIMIT_LABELS[key]}</dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">
                  {num(used)} <span className="text-sm font-normal text-muted-foreground">of {num(max)}</span>
                </dd>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div
                    className={cn('h-full rounded-full', pct >= 100 ? 'bg-destructive' : pct >= 80 ? 'bg-amber-500' : 'bg-primary')}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )
          })}
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">AI replies reset on the 1st of every month. Pending invitations count as team members.</p>
      </section>

      {/* Plans */}
      <section aria-labelledby="plans" className="space-y-4">
        <div>
          <h2 id="plans" className="text-lg font-semibold tracking-tight">Plans</h2>
          <p className="text-sm text-muted-foreground">
            Prices are per month for the whole workspace. Pick a plan and we will contact you to arrange payment by bank transfer, JazzCash or Easypaisa.
          </p>
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          {PAID_PLANS.map((tier) => {
            const p = PLANS[tier]
            const current = currentTier === tier
            const popular = tier === 'GROWTH'
            return (
              <article
                key={tier}
                className={cn('relative flex flex-col rounded-2xl border bg-card p-6 shadow-sm', popular && 'border-primary ring-1 ring-primary')}
              >
                {popular && (
                  <span className="absolute -top-3 left-6 inline-flex items-center gap-1 rounded-full bg-primary px-2.5 py-0.5 text-xs font-medium text-primary-foreground">
                    <Sparkles className="size-3" aria-hidden /> Most popular
                  </span>
                )}
                <h3 className="text-base font-semibold">{p.name}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{p.tagline}</p>
                <p className="mt-4">
                  <span className="text-3xl font-semibold tracking-tight">{formatPkr(p.pricePkr ?? 0)}</span>
                  <span className="text-sm text-muted-foreground"> / month</span>
                </p>
                <ul className="mt-5 flex-1 space-y-2 text-sm">
                  {LIMIT_ORDER.map((key) => (
                    <li key={key} className="flex items-center gap-2">
                      <Check className="size-4 shrink-0 text-primary" aria-hidden />
                      {limitLine(key, p.limits[key])}
                    </li>
                  ))}
                  {FEATURE_ORDER.map((key) => (
                    <li key={key} className={cn('flex items-center gap-2', !p.features[key] && 'text-muted-foreground')}>
                      {p.features[key] ? (
                        <Check className="size-4 shrink-0 text-primary" aria-hidden />
                      ) : (
                        <X className="size-4 shrink-0" aria-hidden />
                      )}
                      {FEATURE_LABELS[key]}
                    </li>
                  ))}
                </ul>
                <Button
                  className="mt-6 w-full"
                  variant={popular ? 'default' : 'outline'}
                  disabled={!canManage || current || busy !== null || pending?.plan === tier}
                  onClick={() => request(tier)}
                >
                  {busy === tier && <Loader2 className="size-4 animate-spin" aria-hidden />}
                  {current ? 'Current plan' : pending?.plan === tier ? 'Requested' : `Choose ${p.name}`}
                </Button>
              </article>
            )
          })}
        </div>
        {!canManage && <p className="text-sm text-muted-foreground">Only the workspace owner can change the plan.</p>}
      </section>
    </div>
  )
}
