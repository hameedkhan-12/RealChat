'use client'

import { useMemo, useState } from 'react'
import { ArrowLeft } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'

export type SlotPickerSlot = {
  /** UTC ISO timestamp used when creating the booking. */
  start: string
  end: string
  /** Local labels in the tenant's timezone, for display only. */
  startLocal: string
  endLocal: string
  dateLocal: string
  /** The office's clock, when the slot is shown on the visitor's own. */
  officeLocal?: string
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  slots: SlotPickerSlot[]
  loading?: boolean
  error?: string | null
  timezone?: string
  onSelectSlot: (slot: SlotPickerSlot) => void
  onRetry?: () => void
}

const SLOTS_PER_DAY = 5

type DayGroup = { date: string; slots: SlotPickerSlot[] }

/**
 * "03:00 PM" -> "3:00 pm" to match the design. Also tolerates raw 24-hour
 * values and older payloads that still include a weekday prefix.
 */
function formatSlotLabel(value: string): string {
  const match = value.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i)
  if (!match) return value
  let hour = Number(match[1])
  const minutes = match[2]
  const meridiem = match[3]?.toUpperCase()
  if (meridiem === 'PM' && hour < 12) hour += 12
  if (meridiem === 'AM' && hour === 12) hour = 0
  return `${((hour + 11) % 12) + 1}:${minutes} ${hour >= 12 ? 'pm' : 'am'}`
}

/** "2026-12-01" -> "Tuesday, 01 December 2026". */
function formatDayLabel(dateLocal: string): string {
  const [year, month, day] = dateLocal.split('-').map(Number)
  if (!year || !month || !day) return dateLocal
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)))
}

function addDay(dateLocal: string): string {
  const [year, month, day] = dateLocal.split('-').map(Number)
  const next = new Date(Date.UTC(year, month - 1, day + 1))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

/** Group slots by day, filling gaps so empty days can show a message. */
function buildDays(slots: SlotPickerSlot[]): DayGroup[] {
  const byDate = new Map<string, SlotPickerSlot[]>()
  for (const slot of slots) {
    const list = byDate.get(slot.dateLocal) ?? []
    list.push(slot)
    byDate.set(slot.dateLocal, list)
  }
  for (const list of byDate.values()) {
    list.sort((a, b) => a.start.localeCompare(b.start))
  }

  const dates = [...byDate.keys()].sort()
  if (dates.length === 0) return []

  const days: DayGroup[] = []
  let cursor = dates[0]
  const last = dates[dates.length - 1]
  // Guard against pathological ranges.
  for (let guard = 0; guard < 400; guard++) {
    days.push({ date: cursor, slots: byDate.get(cursor) ?? [] })
    if (cursor === last) break
    cursor = addDay(cursor)
  }
  return days
}

function formatTimezoneFooter(timezone?: string, slotMinutes = 30): string {
  if (!timezone) return `${slotMinutes} min`
  try {
    const offset = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'longOffset',
    })
      .formatToParts(new Date())
      .find((part) => part.type === 'timeZoneName')?.value
    const label = offset && offset !== 'GMT' ? offset.replace(/^GMT/, 'GMT ') : 'GMT'
    return `${slotMinutes} min - (${label}) ${timezone}`
  } catch {
    return `${slotMinutes} min - ${timezone}`
  }
}

export function SlotPickerDrawer({
  open,
  onOpenChange,
  slots,
  loading,
  error,
  timezone,
  onSelectSlot,
  onRetry,
}: Props) {
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({})
  const days = useMemo(() => buildDays(slots), [slots])

  const slotMinutes = useMemo(() => {
    const first = slots[0]
    if (!first) return 30
    const diff = (new Date(first.end).getTime() - new Date(first.start).getTime()) / 60000
    return Number.isFinite(diff) && diff > 0 ? Math.round(diff) : 30
  }, [slots])

  return (
    <Drawer open={open} onOpenChange={onOpenChange} shouldScaleBackground={false}>
      <DrawerContent className="mx-auto max-h-[88vh] w-full max-w-[520px] rounded-t-2xl bg-background text-foreground">
        <DrawerHeader className="p-0">
          <div className="flex items-center gap-2 px-3 py-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0"
              onClick={() => onOpenChange(false)}
              aria-label="Back"
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <DrawerTitle className="flex-1 text-center text-base font-semibold tracking-tight">
              Select your slot
            </DrawerTitle>
            <span className="h-9 w-9 shrink-0" aria-hidden />
          </div>
          <Separator />
        </DrawerHeader>

        <ScrollArea className="min-h-0 flex-1 max-h-[calc(88vh-7rem)]">
          <div className="px-4 pb-2">
            {loading ? (
              <p className="py-10 text-center text-sm text-muted-foreground">Loading available times…</p>
            ) : error ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm text-muted-foreground">{error}</p>
                {onRetry && (
                  <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                    Try again
                  </Button>
                )}
              </div>
            ) : days.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                No open slots in the next two weeks. Please try again later.
              </p>
            ) : (
              days.map((day) => {
                const expanded = !!expandedDays[day.date]
                const visible = expanded ? day.slots : day.slots.slice(0, SLOTS_PER_DAY)
                return (
                  <div key={day.date} className="py-3">
                    <p className="text-sm font-bold text-foreground">{formatDayLabel(day.date)}</p>
                    {day.slots.length === 0 ? (
                      <p className="mt-2 text-sm text-muted-foreground">No slots available for this day</p>
                    ) : (
                      <div className="mt-2 grid grid-cols-3 gap-2">
                        {visible.map((slot) => (
                          <Button
                            key={slot.start}
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-9 px-2 text-[13px] font-normal"
                            onClick={() => onSelectSlot(slot)}
                          >
                            {formatSlotLabel(slot.startLocal)}
                          </Button>
                        ))}
                        {day.slots.length > SLOTS_PER_DAY && !expanded && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-9 px-2 text-[13px] font-normal"
                            onClick={() => setExpandedDays((prev) => ({ ...prev, [day.date]: true }))}
                          >
                            Show more
                          </Button>
                        )}
                      </div>
                    )}
                    <Separator className="mt-4" />
                  </div>
                )
              })
            )}
          </div>
        </ScrollArea>

        <div className="border-t border-border px-4 py-2 text-center text-xs text-muted-foreground">
          {slots.some((s) => s.officeLocal) ? 'Times are on your clock · ' : ''}
          {formatTimezoneFooter(timezone, slotMinutes)}
        </div>
      </DrawerContent>
    </Drawer>
  )
}
