'use client'

import React, { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { MINUTES_IN_DAY, formatMinute, timeOptions, withValue } from '@/lib/availability'

type Props = {
  value: number
  onChange: (minute: number) => void
  label: string
  min?: number
  max?: number
  disabled?: boolean
  invalid?: boolean
  className?: string
}

/**
 * Native <select>: reliable on mobile, keyboard accessible, and cheap to render for the
 * ~100 options a 15-minute grid produces (a custom listbox per row would be heavy).
 */
export function TimeSelect({ value, onChange, label, min = 0, max = MINUTES_IN_DAY, disabled, invalid, className }: Props) {
  const options = useMemo(() => withValue(timeOptions(min, max), value), [min, max, value])
  return (
    <select
      aria-label={label}
      aria-invalid={invalid || undefined}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className={cn(
        'h-9 rounded-md border bg-background px-2 text-sm tabular-nums shadow-sm transition-colors',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
        invalid && 'border-red-500 focus-visible:ring-red-500',
        className
      )}
    >
      {options.map((m) => (
        <option key={m} value={m}>
          {m === MINUTES_IN_DAY ? '12:00 AM (midnight)' : formatMinute(m)}
        </option>
      ))}
    </select>
  )
}
