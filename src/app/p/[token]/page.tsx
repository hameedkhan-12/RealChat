import type { Metadata } from 'next'
import Image from 'next/image'
import { notFound } from 'next/navigation'
import { Building2, ExternalLink, FileCheck2, MapPin, MessageCircle, ShieldCheck } from 'lucide-react'
import { formatMoney, pkrInWords } from '@/lib/payment-plans'
import { issuedLabel } from '@/lib/project-approvals'
import { getPublicProject } from '@/server/project-approvals'

type Props = { params: Promise<{ token: string }> }

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const data = await getPublicProject((await params).token)
  return {
    title: data ? `${data.project.name} · ${data.company.name}` : 'Project',
    // Shared by link only: keep it out of search engines.
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  }
}

export default async function ProjectPage({ params }: Props) {
  const data = await getPublicProject((await params).token)
  if (!data) notFound()
  const { company, project, approvals, units } = data
  const currency = project.currency || 'PKR'
  const place = [project.location, project.city].filter(Boolean).join(', ')
  const from = units?.availableFrom ?? null
  const words = from != null ? pkrInWords(from, currency) : null
  const wa = company.whatsapp?.replace(/\D/g, '')
  const waText = encodeURIComponent(`Hi, I'm interested in ${project.name}. I live abroad and would like a video call.`)

  return (
    <div className="light min-h-dvh bg-zinc-100 text-zinc-900 [color-scheme:light]">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-5 py-4">
          {company.icon ? (
            <Image src={`https://ucarecdn.com/${company.icon}/`} alt="" width={36} height={36} className="size-9 rounded-lg object-cover" />
          ) : (
            <span className="flex size-9 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">
              {company.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="font-semibold">{company.name}</span>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-4 px-5 py-6 pb-16">
        <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-zinc-200">
          <h1 className="text-2xl font-bold tracking-tight">{project.name}</h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-600">
            <span className="inline-flex items-center gap-1.5">
              <Building2 className="size-4" aria-hidden />
              {project.type.charAt(0) + project.type.slice(1).toLowerCase().replace(/_/g, ' ')}
            </span>
            {place && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="size-4" aria-hidden />
                {place}
              </span>
            )}
          </p>
          {project.description && <p className="mt-4 whitespace-pre-line text-sm text-zinc-700">{project.description}</p>}

          {units ? (
            <div className="mt-6 grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-zinc-50 p-4 ring-1 ring-zinc-200">
                <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Available now</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">{units.available}</p>
                {units.kinds.length > 0 && (
                  <p className="text-xs text-zinc-600">{units.kinds.map((k) => `${k.count} ${k.kind.toLowerCase()}${k.count === 1 ? '' : 's'}`).join(', ')}</p>
                )}
              </div>
              <div className="rounded-xl bg-zinc-50 p-4 ring-1 ring-zinc-200">
                <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Starting from</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">{from != null ? formatMoney(from, currency) : '—'}</p>
                {words && <p className="text-xs text-zinc-600">{words}</p>}
              </div>
            </div>
          ) : (
            project.priceFrom && (
              <div className="mt-6 rounded-xl bg-zinc-50 p-4 ring-1 ring-zinc-200">
                <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Starting from</p>
                <p className="mt-1 text-2xl font-bold">{project.priceFrom}</p>
              </div>
            )
          )}
        </section>

        <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-zinc-200">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <ShieldCheck className="size-5 text-emerald-600" aria-hidden /> Approvals
          </h2>
          {approvals.length === 0 ? (
            <p className="mt-2 text-sm text-zinc-600">Ask {company.name} for the approval documents and their reference numbers.</p>
          ) : (
            <>
              <p className="mt-1 text-sm text-zinc-600">Check each one with the authority that issued it before you pay anything.</p>
              <ul className="mt-4 divide-y divide-zinc-200">
                {approvals.map((a) => (
                  <li key={a.id} className="flex items-start gap-3 py-3">
                    <FileCheck2 className="mt-0.5 size-5 shrink-0 text-emerald-600" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        {a.title} <span className="font-normal text-zinc-500">· {a.authority}</span>
                      </p>
                      {(a.reference || a.issuedOn) && (
                        <p className="text-xs text-zinc-500">
                          {[a.reference && `Ref. ${a.reference}`, a.issuedOn && `Issued ${issuedLabel(a.issuedOn)}`].filter(Boolean).join(' · ')}
                        </p>
                      )}
                      <div className="mt-1 flex flex-wrap gap-4 text-xs font-medium">
                        {a.verifyUrl && (
                          <a href={a.verifyUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-indigo-600 hover:underline">
                            Check with {a.authority} <ExternalLink className="size-3" aria-hidden />
                          </a>
                        )}
                        {a.documentUrl && (
                          <a href={a.documentUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-indigo-600 hover:underline">
                            View document <ExternalLink className="size-3" aria-hidden />
                          </a>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        {wa && wa.length >= 10 && (
          <a
            href={`https://wa.me/${wa}?text=${waText}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
          >
            <MessageCircle className="size-4" aria-hidden /> Ask on WhatsApp or book a video call
          </a>
        )}

        <p className="px-4 text-center text-xs text-zinc-500">
          Prices and availability change. {company.name} confirms the final terms in the booking agreement.
        </p>
      </main>
    </div>
  )
}
