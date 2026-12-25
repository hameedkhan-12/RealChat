'use client'

import React, { useMemo } from 'react'
import { Label } from '@/components/ui/label'
import {
  BUFFER_OPTIONS,
  MAX_DAYS_AHEAD_OPTIONS,
  MIN_NOTICE_OPTIONS,
  SLOT_DURATION_OPTIONS,
  formatDuration,
  type BookingSettings,
} from '@/lib/availability'
import { cn } from '@/lib/utils'

type Props = {
  settings: BookingSettings
  onChange: (settings: BookingSettings) => void
  readOnly: boolean
  timezoneChanged: boolean
}

const COMMON_TIMEZONES = [
  'Asia/Karachi',
  'Asia/Dubai',
  'Asia/Riyadh',
  'Asia/Kolkata',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
]

function allTimezones(current: string): string[] {
  let all: string[] = []
  try {
    all = ((Intl as any).supportedValuesOf?.('timeZone') as string[] | undefined) ?? []
  } catch {
    all = []
  }
  const set = new Set([...COMMON_TIMEZONES, ...all, current])
  return [...set].filter((tz) => !COMMON_TIMEZONES.includes(tz))
}

function offsetLabel(timeZone: string): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' })
      .formatToParts(new Date())
      .find((p) => p.type === 'timeZoneName')
    return part?.value ?? ''
  } catch {
    return ''
  }
}

const selectClass =
  'h-9 w-full rounded-md border bg-background px-2 text-sm shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60'

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-sm font-medium">
        {label}
      </Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

/** Keeps a legacy value (set via seed/SQL) selectable instead of silently snapping to an option. */
function opts(base: number[], current: number) {
  return base.includes(current) ? base : [...base, current].sort((a, b) => a - b)
}

export function BookingRules({ settings, onChange, readOnly, timezoneChanged }: Props) {
  const set = <K extends keyof BookingSettings>(key: K, value: BookingSettings[K]) =>
    onChange({ ...settings, [key]: value })
  const others = useMemo(() => allTimezones(settings.timezone), [settings.timezone])

  return (
    <div className="space-y-4">
      <Field id="slot-minutes" label="Meeting length" hint="How long each booking lasts.">
        <select
          id="slot-minutes"
          className={selectClass}
          disabled={readOnly}
          value={settings.slotMinutes}
          onChange={(e) => set('slotMinutes', Number(e.target.value))}
        >
          {opts(SLOT_DURATION_OPTIONS, settings.slotMinutes).map((m) => (
            <option key={m} value={m}>
              {formatDuration(m)}
            </option>
          ))}
        </select>
      </Field>

      <Field id="buffer-minutes" label="Break between meetings" hint="Gap kept free after each meeting.">
        <select
          id="buffer-minutes"
          className={selectClass}
          disabled={readOnly}
          value={settings.bufferMinutes}
          onChange={(e) => set('bufferMinutes', Number(e.target.value))}
        >
          {opts(BUFFER_OPTIONS, settings.bufferMinutes).map((m) => (
            <option key={m} value={m}>
              {m === 0 ? 'No break' : formatDuration(m)}
            </option>
          ))}
        </select>
      </Field>

      <Field id="min-notice" label="Minimum notice" hint="Visitors can't book sooner than this before the start.">
        <select
          id="min-notice"
          className={selectClass}
          disabled={readOnly}
          value={settings.minNoticeHours}
          onChange={(e) => set('minNoticeHours', Number(e.target.value))}
        >
          {opts(MIN_NOTICE_OPTIONS, settings.minNoticeHours).map((hrs) => (
            <option key={hrs} value={hrs}>
              {hrs === 0 ? 'No minimum' : hrs % 24 === 0 ? `${hrs / 24} day${hrs === 24 ? '' : 's'}` : `${hrs} hour${hrs === 1 ? '' : 's'}`}
            </option>
          ))}
        </select>
      </Field>

      <Field id="max-days" label="Booking window" hint="How far ahead visitors can book.">
        <select
          id="max-days"
          className={selectClass}
          disabled={readOnly}
          value={settings.maxDaysAhead}
          onChange={(e) => set('maxDaysAhead', Number(e.target.value))}
        >
          {opts(MAX_DAYS_AHEAD_OPTIONS, settings.maxDaysAhead).map((d) => (
            <option key={d} value={d}>
              Next {d} days
            </option>
          ))}
        </select>
      </Field>

      <Field
        id="timezone"
        label="Your timezone"
        hint="All hours on this page are in this timezone."
      >
        <select
          id="timezone"
          className={selectClass}
          disabled={readOnly}
          value={settings.timezone}
          onChange={(e) => set('timezone', e.target.value)}
        >
          <optgroup label="Common">
            {COMMON_TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz.replace('_', ' ')} ({offsetLabel(tz)})
              </option>
            ))}
          </optgroup>
          <optgroup label="All timezones">
            {others.map((tz) => (
              <option key={tz} value={tz}>
                {tz.replace(/_/g, ' ')}
              </option>
            ))}
          </optgroup>
        </select>
        <p className={cn('text-xs text-amber-600', !timezoneChanged && 'hidden')}>
          Changing timezone moves your weekly hours to the new clock. Existing bookings keep their exact time.
        </p>
      </Field>

      <div className="space-y-3 rounded-lg border p-3">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-primary"
            disabled={readOnly}
            checked={settings.videoVisitsEnabled}
            onChange={(e) => set('videoVisitsEnabled', e.target.checked)}
          />
          <span>
            <span className="block text-sm font-medium">Offer video calls</span>
            <span className="block text-xs text-muted-foreground">
              Buyers abroad can book a video walkthrough in the same hours instead of a site visit. They see times on their own clock.
            </span>
          </span>
        </label>
        {settings.videoVisitsEnabled && (
          <Field
            id="video-meeting-url"
            label="Meeting link (optional)"
            hint="A Google Meet or Zoom room link sent with every video call. Leave it empty to call buyers on WhatsApp video."
          >
            <input
              id="video-meeting-url"
              type="url"
              inputMode="url"
              placeholder="https://meet.google.com/abc-defg-hij"
              className={selectClass}
              disabled={readOnly}
              value={settings.videoMeetingUrl ?? ''}
              onChange={(e) => set('videoMeetingUrl', e.target.value || null)}
            />
          </Field>
        )}
      </div>
    </div>
  )
}
