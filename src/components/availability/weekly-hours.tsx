'use client'

import React, { useState } from 'react'
import { Copy, Plus, Trash2, AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { TimeSelect } from './time-select'
import {
  WEEKDAY_NAMES,
  WEEKDAY_ORDER,
  WEEKDAY_SHORT,
  copyDayTo,
  formatDuration,
  intervalProblems,
  intervalTooShort,
  previewSlots,
  problemMessage,
  suggestNextInterval,
  type Interval,
  type WeekSchedule,
} from '@/lib/availability'

type Props = {
  week: WeekSchedule
  onChange: (week: WeekSchedule) => void
  slotMinutes: number
  bufferMinutes: number
  readOnly: boolean
}

export function WeeklyHours({ week, onChange, slotMinutes, bufferMinutes, readOnly }: Props) {
  const setDay = (weekday: number, intervals: Interval[]) => onChange({ ...week, [weekday]: intervals })

  return (
    <ul className="divide-y rounded-xl border bg-card">
      {WEEKDAY_ORDER.map((weekday) => (
        <DayRow
          key={weekday}
          weekday={weekday}
          intervals={week[weekday] ?? []}
          slotMinutes={slotMinutes}
          bufferMinutes={bufferMinutes}
          readOnly={readOnly}
          onChange={(intervals) => setDay(weekday, intervals)}
          onCopy={(targets) => onChange(copyDayTo(week, weekday, targets))}
        />
      ))}
    </ul>
  )
}

type RowProps = {
  weekday: number
  intervals: Interval[]
  slotMinutes: number
  bufferMinutes: number
  readOnly: boolean
  onChange: (intervals: Interval[]) => void
  onCopy: (targets: number[]) => void
}

function DayRow({ weekday, intervals, slotMinutes, bufferMinutes, readOnly, onChange, onCopy }: RowProps) {
  const open = intervals.length > 0
  const problems = intervalProblems(intervals)
  const slotCount = previewSlots(intervals, slotMinutes, bufferMinutes).length
  const name = WEEKDAY_NAMES[weekday]

  const toggle = (on: boolean) => {
    if (on) onChange([suggestNextInterval([]) ?? { startMinute: 540, endMinute: 1020 }])
    else onChange([])
  }

  const update = (index: number, patch: Partial<Interval>) =>
    onChange(intervals.map((iv, i) => (i === index ? { ...iv, ...patch } : iv)))

  const remove = (index: number) => onChange(intervals.filter((_, i) => i !== index))

  const next = suggestNextInterval(intervals)

  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start">
      <div className="flex w-full items-center gap-3 sm:w-44 sm:pt-1.5">
        <Switch checked={open} onCheckedChange={toggle} disabled={readOnly} aria-label={`${name} available`} />
        <div className="leading-tight">
          <p className={cn('text-sm font-semibold', !open && 'text-muted-foreground')}>{name}</p>
          {open && (
            <p className="text-xs text-muted-foreground">
              {slotCount} {slotCount === 1 ? 'slot' : 'slots'}
            </p>
          )}
        </div>
      </div>

      <div className="min-w-0 flex-1">
        {!open ? (
          <p className="pt-1.5 text-sm text-muted-foreground">Unavailable</p>
        ) : (
          <div className="space-y-2">
            {intervals.map((iv, index) => {
              const problem = problems[index]
              const short = !problem && intervalTooShort(iv, slotMinutes)
              return (
                <div key={index}>
                  <div className="flex flex-wrap items-center gap-2">
                    <TimeSelect
                      label={`${name} start time ${index + 1}`}
                      value={iv.startMinute}
                      max={1425}
                      disabled={readOnly}
                      invalid={!!problem}
                      onChange={(m) => update(index, { startMinute: m })}
                    />
                    <span className="text-muted-foreground" aria-hidden>
                      –
                    </span>
                    <TimeSelect
                      label={`${name} end time ${index + 1}`}
                      value={iv.endMinute}
                      min={15}
                      disabled={readOnly}
                      invalid={!!problem}
                      onChange={(m) => update(index, { endMinute: m })}
                    />
                    {!readOnly && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-9 w-9 text-muted-foreground hover:text-red-600"
                        onClick={() => remove(index)}
                        aria-label={`Remove ${name} interval ${index + 1}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                  {problem && (
                    <p role="alert" className="mt-1 flex items-center gap-1 text-xs text-red-600">
                      <AlertTriangle className="h-3 w-3" /> {problemMessage(problem)}
                    </p>
                  )}
                  {short && (
                    <p className="mt-1 flex items-center gap-1 text-xs text-amber-600">
                      <AlertTriangle className="h-3 w-3" /> Shorter than a {formatDuration(slotMinutes)} slot, so no
                      bookings will fit here.
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {!readOnly && open && (
        <div className="flex items-center gap-1 sm:pt-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!next}
            onClick={() => next && onChange([...intervals, next])}
            title={next ? 'Add another interval (for example after a break)' : 'No room for another interval'}
          >
            <Plus className="mr-1 h-4 w-4" /> Add
          </Button>
          <CopyTo weekday={weekday} onApply={onCopy} />
        </div>
      )}
    </li>
  )
}

function CopyTo({ weekday, onApply }: { weekday: number; onApply: (targets: number[]) => void }) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<number[]>([])
  const others = WEEKDAY_ORDER.filter((d) => d !== weekday)

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (v) setPicked([])
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label={`Copy ${WEEKDAY_NAMES[weekday]} hours to other days`}>
          <Copy className="mr-1 h-4 w-4" /> Copy
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 space-y-3">
        <p className="text-sm font-medium">Copy {WEEKDAY_NAMES[weekday]}&apos;s hours to</p>
        <div className="space-y-2">
          {others.map((d) => (
            <label key={d} className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={picked.includes(d)}
                onCheckedChange={(v) => setPicked((p) => (v ? [...p, d] : p.filter((x) => x !== d)))}
              />
              {WEEKDAY_SHORT[d]}
            </label>
          ))}
        </div>
        <div className="flex justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setPicked([...others])}>
            All
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={picked.length === 0}
            onClick={() => {
              onApply(picked)
              setOpen(false)
            }}
          >
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
