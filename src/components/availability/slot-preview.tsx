'use client'

import React, { useState } from 'react'
import { cn } from '@/lib/utils'
import {
  WEEKDAY_ORDER,
  WEEKDAY_SHORT,
  formatMinute,
  previewSlots,
  type WeekSchedule,
} from '@/lib/availability'

type Props = {
  week: WeekSchedule
  slotMinutes: number
  bufferMinutes: number
  timezone: string
}

/** Shows exactly the start times visitors would be offered on a typical week day. */
export function SlotPreview({ week, slotMinutes, bufferMinutes, timezone }: Props) {
  const firstOpen = WEEKDAY_ORDER.find((d) => (week[d] ?? []).length > 0) ?? 1
  const [selected, setSelected] = useState<number>(firstOpen)
  const day = (week[selected] ?? []).length > 0 ? selected : firstOpen
  const slots = previewSlots(week[day] ?? [], slotMinutes, bufferMinutes)

  return (
    <div>
      <div role="tablist" aria-label="Preview day" className="mb-3 flex flex-wrap gap-1">
        {WEEKDAY_ORDER.map((d) => {
          const open = (week[d] ?? []).length > 0
          return (
            <button
              key={d}
              type="button"
              role="tab"
              aria-selected={d === day}
              disabled={!open}
              onClick={() => setSelected(d)}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                d === day ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/70',
                !open && 'cursor-not-allowed opacity-40'
              )}
            >
              {WEEKDAY_SHORT[d]}
            </button>
          )
        })}
      </div>

      {slots.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          No slots yet. Turn on a day and set its hours.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4">
            {slots.map((s) => (
              <span
                key={s.startMinute}
                className="rounded-md border bg-background px-2 py-1.5 text-center text-xs font-medium tabular-nums"
              >
                {formatMinute(s.startMinute)}
              </span>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            {slots.length} {slots.length === 1 ? 'slot' : 'slots'} · times in {timezone.replace(/_/g, ' ')}. Notice
            period, existing bookings and blocked dates are applied on top of this.
          </p>
        </>
      )}
    </div>
  )
}
