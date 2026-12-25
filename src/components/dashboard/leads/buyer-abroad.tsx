'use client'

import { useSyncExternalStore } from 'react'
import { Plane } from 'lucide-react'
import { phoneKey } from '@/lib/contact-keys'
import { buyerCountry, clock } from '@/lib/overseas'
import { cn } from '@/lib/utils'

const subscribeMinute = (tick: () => void) => {
  const id = setInterval(tick, 15_000)
  return () => clearInterval(id)
}
const currentMinute = () => Math.floor(Date.now() / 60_000)

/**
 * "Abroad · UAE · 10:42 pm there" for a buyer with a foreign number, so the
 * team knows before calling. The clock appears after mount (it is "now").
 */
export function BuyerAbroad({ phone, className }: { phone: string | null | undefined; className?: string }) {
  const country = buyerCountry(phoneKey(phone))
  // The current minute in the browser; null while rendering on the server.
  const minute = useSyncExternalStore(subscribeMinute, currentMinute, () => null)
  const now = minute === null ? null : new Date(minute * 60_000)
  if (!country) return null
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 ring-1 ring-inset ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/20',
        className,
      )}
      title="From the country code of their phone number"
    >
      <Plane className="size-3" aria-hidden />
      Abroad · {country.name}
      {country.timeZone && now ? ` · ${clock(now, country.timeZone)} there` : ''}
    </span>
  )
}
