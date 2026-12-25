'use client'

import { useMemo, useState } from 'react'
import { CalendarCheck, Loader2 } from 'lucide-react'
import { browserZone, localizeStart } from '@/lib/overseas'

/** `date` and `time` are on the buyer's clock; `officeLocal` is the office's when it differs. */
type Slot = { startsAt: string; date: string; time: string; officeLocal?: string }

const ERRORS: Record<string, string> = {
  SLOT_UNAVAILABLE: 'Someone just took that time. Please pick another.',
  RATE_LIMITED: 'Too many tries. Please wait a few minutes.',
  PLAN_EXPIRED: 'This offer has ended. Please contact the sales team.',
  VALIDATION: 'Please check your name and phone number.',
  VIDEO_VISITS_OFF: 'Video calls are not available right now. Please book a visit instead.',
}

function dayLabel(date: string) {
  // `date` is yyyy-mm-dd in the company's timezone; label it without shifting days.
  const d = new Date(`${date}T12:00:00Z`)
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
}

export function BookVisit({ token, alreadyBooked, company }: { token: string; alreadyBooked: boolean; company: string }) {
  const [open, setOpen] = useState(false)
  const [slots, setSlots] = useState<Slot[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [day, setDay] = useState<string | null>(null)
  const [slot, setSlot] = useState<Slot | null>(null)
  const [form, setForm] = useState({ name: '', phone: '', email: '' })
  const [error, setError] = useState<string | null>(null)
  const [booked, setBooked] = useState<Slot | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [videoOffered, setVideoOffered] = useState(false)
  const [video, setVideo] = useState(false)
  const [localTimes, setLocalTimes] = useState(false)

  const days = useMemo(() => {
    const map = new Map<string, Slot[]>()
    for (const s of slots ?? []) map.set(s.date, [...(map.get(s.date) ?? []), s])
    return [...map.entries()]
  }, [slots])

  const start = async () => {
    setOpen(true)
    if (slots) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/plan/${encodeURIComponent(token)}/availability`, { cache: 'no-store' })
      const body = await res.json()
      if (!res.ok || !body.ok) throw new Error(body.error ?? 'FAILED')
      const zone = browserZone()
      const shown: Slot[] = (body.slots as Slot[]).map((s) => {
        const local = localizeStart(s.startsAt, body.timezone, zone)
        return local ? { ...s, ...local } : s
      })
      setSlots(shown)
      setLocalTimes(shown.some((s) => s.officeLocal))
      setVideoOffered(body.videoVisits === true)
      setDay(shown[0]?.date ?? null)
    } catch (e) {
      setError(ERRORS[(e as Error).message] ?? 'Could not load visit times. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!slot) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch(`/api/plan/${encodeURIComponent(token)}/book`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startsAt: slot.startsAt,
          name: form.name,
          phone: form.phone,
          email: form.email || undefined,
          visitorTimezone: browserZone() ?? undefined,
          mode: video && videoOffered ? 'VIDEO' : undefined,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.ok) {
        setError(ERRORS[body.error] ?? 'Could not book the visit. Please try again.')
        if (body.error === 'SLOT_UNAVAILABLE') {
          setSlots((prev) => prev?.filter((s) => s.startsAt !== slot.startsAt) ?? null)
          setSlot(null)
        }
        return
      }
      setBooked(slot)
    } catch {
      setError('Could not book the visit. Please check your connection.')
    } finally {
      setSubmitting(false)
    }
  }

  if (booked) {
    return (
      <section className="rounded-2xl bg-emerald-50 p-6 text-emerald-900 ring-1 ring-emerald-200" role="status">
        <p className="flex items-center gap-2 font-semibold">
          <CalendarCheck className="size-5" aria-hidden /> {video ? 'Your video call is booked' : 'Your visit is booked'}
        </p>
        <p className="mt-1 text-sm">
          {dayLabel(booked.date)} at {booked.time}
          {booked.officeLocal ? ` your time (${booked.officeLocal})` : ''}. {company} will confirm with you shortly.
        </p>
      </section>
    )
  }

  return (
    <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-zinc-200">
      <h2 className="text-base font-semibold">{videoOffered ? 'See it in person or on video' : 'See it in person'}</h2>
      <p className="mt-1 text-sm text-zinc-600">
        {alreadyBooked ? 'You already booked a visit. You can book another time if you need to.' : 'Pick a time that suits you and we will show you the property.'}
      </p>

      {!open ? (
        <button
          type="button"
          onClick={() => void start()}
          className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
        >
          <CalendarCheck className="size-4" aria-hidden /> Book a visit
        </button>
      ) : loading ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-zinc-600">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Finding open times…
        </p>
      ) : days.length === 0 ? (
        <p className="mt-4 text-sm text-zinc-600">{error ?? 'No open times in the next two weeks. The sales team will arrange one with you.'}</p>
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-4">
          {videoOffered && (
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="How would you like to see it?">
              {[
                { v: false, label: 'Visit in person', hint: 'At the site or office' },
                { v: true, label: 'Video call', hint: 'A live walkthrough from anywhere' },
              ].map((o) => (
                <button
                  key={o.label}
                  type="button"
                  role="radio"
                  aria-checked={video === o.v}
                  onClick={() => setVideo(o.v)}
                  className={`rounded-xl p-3 text-left ring-1 transition ${video === o.v ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white text-zinc-800 ring-zinc-300 hover:bg-zinc-50'}`}
                >
                  <span className="block text-sm font-semibold">{o.label}</span>
                  <span className={`block text-xs ${video === o.v ? 'text-indigo-100' : 'text-zinc-500'}`}>{o.hint}</span>
                </button>
              ))}
            </div>
          )}
          {localTimes && <p className="text-xs text-zinc-500">Times are on your own clock.</p>}
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="radiogroup" aria-label="Day">
            {days.map(([d]) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={day === d}
                onClick={() => {
                  setDay(d)
                  setSlot(null)
                }}
                className={`shrink-0 rounded-lg px-3 py-2 text-sm font-medium ring-1 transition ${day === d ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white text-zinc-700 ring-zinc-300 hover:bg-zinc-50'}`}
              >
                {dayLabel(d)}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Time">
            {(days.find(([d]) => d === day)?.[1] ?? []).map((s) => (
              <button
                key={s.startsAt}
                type="button"
                role="radio"
                aria-checked={slot?.startsAt === s.startsAt}
                onClick={() => setSlot(s)}
                className={`rounded-lg px-2 py-2 text-sm tabular-nums ring-1 transition ${slot?.startsAt === s.startsAt ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white text-zinc-700 ring-zinc-300 hover:bg-zinc-50'}`}
              >
                {s.time}
                {s.officeLocal && <span className="block text-[10px] opacity-70">{s.officeLocal}</span>}
              </button>
            ))}
          </div>

          {slot && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                <span className="mb-1 block font-medium">Your name</span>
                <input required minLength={2} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} className="h-10 w-full rounded-lg border border-zinc-300 bg-white px-3 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium">Phone (WhatsApp)</span>
                <input required type="tel" inputMode="tel" placeholder="03xx xxxxxxx" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} className="h-10 w-full rounded-lg border border-zinc-300 bg-white px-3 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="mb-1 block font-medium">Email <span className="font-normal text-zinc-500">(optional, for a calendar invite)</span></span>
                <input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} className="h-10 w-full rounded-lg border border-zinc-300 bg-white px-3 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20" />
              </label>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-60 sm:col-span-2"
              >
                {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />}
                {video && videoOffered ? 'Book a video call' : 'Book'} {dayLabel(slot.date)} at {slot.time}
              </button>
            </div>
          )}
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </form>
      )}
    </section>
  )
}
