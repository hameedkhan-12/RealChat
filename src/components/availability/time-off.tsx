'use client'

import React, { useMemo, useState } from 'react'
import { eachDayOfInterval, format, startOfDay } from 'date-fns'
import type { DateRange } from 'react-day-picker'
import { CalendarOff, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import {
  MAX_EXCEPTIONS_PER_REQUEST,
  groupConsecutiveDates,
  parseYmd,
  toYmd,
} from '@/lib/availability'

type Exception = { id: string; date: string; closed: boolean }

type Props = {
  exceptions: Exception[]
  canEdit: boolean
  busy: boolean
  onAdd: (dates: string[]) => Promise<boolean>
  onRemove: (ids: string[]) => Promise<boolean>
}

function labelRun(start: string, end: string) {
  const a = parseYmd(start)!
  const b = parseYmd(end)!
  if (start === end) return format(a, 'EEE d MMM yyyy')
  const sameYear = a.getFullYear() === b.getFullYear()
  return `${format(a, sameYear ? 'EEE d MMM' : 'EEE d MMM yyyy')} – ${format(b, 'EEE d MMM yyyy')}`
}

export function TimeOff({ exceptions, canEdit, busy, onAdd, onRemove }: Props) {
  const [range, setRange] = useState<DateRange | undefined>()
  const [showPast, setShowPast] = useState(false)
  const today = startOfDay(new Date())
  const todayYmd = toYmd(today)

  const closed = useMemo(() => exceptions.filter((e) => e.closed), [exceptions])
  const blockedDates = useMemo(
    () => closed.map((e) => parseYmd(e.date)).filter((d): d is Date => d !== null),
    [closed]
  )
  const upcoming = useMemo(() => groupConsecutiveDates(closed.filter((e) => e.date >= todayYmd)), [closed, todayYmd])
  const past = useMemo(
    () => groupConsecutiveDates(closed.filter((e) => e.date < todayYmd)).reverse(),
    [closed, todayYmd]
  )

  const selectedDays = range?.from ? eachDayOfInterval({ start: range.from, end: range.to ?? range.from }) : []
  const tooMany = selectedDays.length > MAX_EXCEPTIONS_PER_REQUEST

  const block = async () => {
    if (selectedDays.length === 0 || tooMany) return
    const ok = await onAdd(selectedDays.map(toYmd))
    if (ok) setRange(undefined)
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[auto_1fr]">
      <div className="rounded-xl border bg-card p-2">
        <Calendar
          mode="range"
          selected={range}
          onSelect={setRange}
          disabled={canEdit ? { before: today } : () => true}
          modifiers={{ blocked: blockedDates }}
          modifiersClassNames={{ blocked: 'bg-red-100 text-red-700 line-through dark:bg-red-950 dark:text-red-300' }}
          numberOfMonths={1}
        />
        <div className="flex items-center justify-between gap-2 border-t p-3">
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {selectedDays.length === 0
              ? 'Pick one day, or click two days for a range.'
              : tooMany
                ? `Choose at most ${MAX_EXCEPTIONS_PER_REQUEST} days at a time.`
                : `${selectedDays.length} ${selectedDays.length === 1 ? 'day' : 'days'} selected`}
          </p>
          <Button type="button" size="sm" disabled={!canEdit || busy || selectedDays.length === 0 || tooMany} onClick={block}>
            Block dates
          </Button>
        </div>
      </div>

      <div>
        <h3 className="mb-1 text-sm font-semibold">Blocked dates</h3>
        <p className="mb-3 text-xs text-muted-foreground">
          Visitors can&apos;t book these days, even if your weekly hours are open. Changes here apply immediately.
        </p>
        {upcoming.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
            <CalendarOff className="h-6 w-6" />
            No upcoming time off. Select dates on the calendar to block holidays or leave.
          </div>
        ) : (
          <ul className="space-y-2">
            {upcoming.map((run) => (
              <RunItem key={run.start} run={run} canEdit={canEdit} busy={busy} onRemove={onRemove} />
            ))}
          </ul>
        )}

        {past.length > 0 && (
          <div className="mt-4">
            <button
              type="button"
              className="text-xs text-muted-foreground underline-offset-2 hover:underline"
              onClick={() => setShowPast((v) => !v)}
            >
              {showPast ? 'Hide' : 'Show'} past dates ({past.length})
            </button>
            {showPast && (
              <ul className="mt-2 space-y-2 opacity-70">
                {past.map((run) => (
                  <RunItem key={run.start} run={run} canEdit={canEdit} busy={busy} onRemove={onRemove} />
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function RunItem({
  run,
  canEdit,
  busy,
  onRemove,
}: {
  run: { start: string; end: string; days: number; ids: string[] }
  canEdit: boolean
  busy: boolean
  onRemove: (ids: string[]) => Promise<boolean>
}) {
  return (
    <li className="flex items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2">
      <div>
        <p className="text-sm font-medium">{labelRun(run.start, run.end)}</p>
        {run.days > 1 && <p className="text-xs text-muted-foreground">{run.days} days</p>}
      </div>
      {canEdit && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-red-600"
          disabled={busy}
          onClick={() => onRemove(run.ids)}
          aria-label={`Unblock ${labelRun(run.start, run.end)}`}
        >
          <X className="h-4 w-4" />
        </Button>
      )}
    </li>
  )
}
