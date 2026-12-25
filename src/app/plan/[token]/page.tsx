import type { Metadata } from 'next'
import Image from 'next/image'
import { notFound } from 'next/navigation'
import { Building2, CalendarClock, ExternalLink, MapPin, ShieldCheck } from 'lucide-react'
import { formatMoney, pkrInWords, scheduleTotal } from '@/lib/payment-plans'
import { getPublicPaymentPlan } from '@/server/payment-plans'
import { PlanViewBeacon } from './view-beacon'
import { BookVisit } from './book-visit'

type Props = { params: Promise<{ token: string }> }

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const plan = await getPublicPaymentPlan((await params).token)
  return {
    title: plan ? `${plan.title} · ${plan.company.name}` : 'Payment plan',
    // A personal page: keep it out of search engines and out of Referer headers.
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  }
}

function dateLabel(iso: string, timeZone: string) {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone })
}

export default async function PaymentPlanPage({ params }: Props) {
  const { token } = await params
  const plan = await getPublicPaymentPlan(token)
  if (!plan) notFound()

  const words = pkrInWords(plan.totalPrice, plan.currency)
  const sum = scheduleTotal(plan.installments)

  return (
    // The page always renders light: it is a document sent to a buyer, not the dashboard.
    <div className="light min-h-dvh bg-zinc-100 text-zinc-900 [color-scheme:light]">
      <PlanViewBeacon token={plan.token} />
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-5 py-4">
          {plan.company.icon ? (
            <Image src={`https://ucarecdn.com/${plan.company.icon}/`} alt="" width={36} height={36} className="size-9 rounded-lg object-cover" />
          ) : (
            <span className="flex size-9 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">
              {plan.company.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="font-semibold">{plan.company.name}</span>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-4 px-5 py-6 pb-16">
        <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-zinc-200">
          <p className="text-sm font-medium text-indigo-600">
            {plan.buyerFirstName ? `Prepared for ${plan.buyerFirstName}` : 'Your payment plan'}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{plan.title}</h1>
          {plan.project && (
            <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-600">
              <span className="inline-flex items-center gap-1.5">
                <Building2 className="size-4" aria-hidden />
                {plan.project.name}
              </span>
              {(plan.project.location || plan.project.city) && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="size-4" aria-hidden />
                  {[plan.project.location, plan.project.city].filter(Boolean).join(', ')}
                </span>
              )}
            </p>
          )}
          {plan.unitDetails && <p className="mt-3 whitespace-pre-line text-sm text-zinc-700">{plan.unitDetails}</p>}

          <div className="mt-6 rounded-xl bg-zinc-50 p-4 ring-1 ring-zinc-200">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Total price</p>
            <p className="mt-1 text-3xl font-bold tabular-nums">{formatMoney(plan.totalPrice, plan.currency)}</p>
            {words && <p className="text-sm text-zinc-600">{words}</p>}
          </div>
        </section>

        <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-zinc-200">
          <h2 className="text-base font-semibold">Payment schedule</h2>
          <ol className="mt-4 divide-y divide-zinc-200">
            {plan.installments.map((row, i) => (
              <li key={i} className="flex items-start justify-between gap-4 py-3">
                <span>
                  <span className="block text-sm font-medium">{row.label}</span>
                  {row.due && <span className="block text-xs text-zinc-500">{row.due}</span>}
                </span>
                <span className="text-right">
                  <span className="block text-sm font-semibold tabular-nums">
                    {row.count > 1 ? `${row.count} × ${formatMoney(row.amount, plan.currency)}` : formatMoney(row.amount, plan.currency)}
                  </span>
                  {row.count > 1 && (
                    <span className="block text-xs tabular-nums text-zinc-500">{formatMoney(row.amount * row.count, plan.currency)} in total</span>
                  )}
                </span>
              </li>
            ))}
          </ol>
          <div className="mt-2 flex justify-between border-t border-zinc-300 pt-3 text-sm font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatMoney(sum, plan.currency)}</span>
          </div>
        </section>

        {plan.approvals.length > 0 && (
          <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-zinc-200">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <ShieldCheck className="size-5 text-emerald-600" aria-hidden /> Approvals
            </h2>
            <p className="mt-1 text-sm text-zinc-600">Check each one with the authority that issued it before you pay.</p>
            <ul className="mt-3 space-y-2">
              {plan.approvals.map((a, i) => (
                <li key={i} className="text-sm">
                  <span className="font-medium">{a.title}</span>
                  <span className="text-zinc-500"> · {a.authority}{a.reference ? ` · Ref. ${a.reference}` : ''}</span>
                  {a.verifyUrl && (
                    <a href={a.verifyUrl} target="_blank" rel="noopener noreferrer nofollow" className="ml-2 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline">
                      Check <ExternalLink className="size-3" aria-hidden />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {plan.note && (
          <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-zinc-200">
            <p className="whitespace-pre-line text-sm text-zinc-700">{plan.note}</p>
            {plan.agentName && <p className="mt-3 text-sm font-medium">{plan.agentName}, {plan.company.name}</p>}
          </section>
        )}

        {plan.expired ? (
          <section className="rounded-2xl bg-amber-50 p-6 text-sm text-amber-900 ring-1 ring-amber-200">
            This offer ended on {dateLabel(plan.validUntil!, plan.company.timezone)}. Prices may have changed: please contact{' '}
            {plan.agentName ?? plan.company.name} for an updated plan.
          </section>
        ) : (
          <BookVisit token={plan.token} alreadyBooked={plan.visitBooked} company={plan.company.name} />
        )}

        <p className="flex items-center justify-center gap-1.5 px-4 text-center text-xs text-zinc-500">
          <CalendarClock className="size-3.5" aria-hidden />
          {plan.validUntil && !plan.expired
            ? `Offer valid until ${dateLabel(plan.validUntil, plan.company.timezone)}. `
            : ''}
          Final terms are in the booking agreement.
        </p>
      </main>
    </div>
  )
}
