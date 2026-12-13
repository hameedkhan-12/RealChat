'use client'

import {
  onAddAvailabilityExceptions,
  onGetAllAccountDomains,
  onGetAvailability,
  onRemoveAvailabilityExceptions,
  onSaveAvailability,
} from '@/actions/settings'
import InfoBar from '@/components/infobar'
import { BookingRules } from '@/components/availability/booking-rules'
import { SlotPreview } from '@/components/availability/slot-preview'
import { TimeOff } from '@/components/availability/time-off'
import { WeeklyHours } from '@/components/availability/weekly-hours'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  PRESETS,
  WEEKDAY_ORDER,
  formatHours,
  normalizeWeek,
  weekEquals,
  weekFromRules,
  weekHasProblems,
  weekTotals,
  type AvailabilityPayload,
  type BookingSettings,
  type WeekSchedule,
} from '@/lib/availability'
import { AlertTriangle, Clock, Info, Loader2 } from 'lucide-react'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'

type DomainOption = { id: string; name: string }

const errorText = (error?: string) => {
  switch (error) {
    case 'FORBIDDEN':
      return 'Only an owner can change availability.'
    case 'VALIDATION':
      return 'Some values are invalid. Check the highlighted times.'
    case 'UNAUTHORIZED':
      return 'Your session expired. Please sign in again.'
    default:
      return 'Something went wrong. Please try again.'
  }
}

const AvailabilityPage = () => {
  const [domains, setDomains] = useState<DomainOption[]>([])
  const [domainId, setDomainId] = useState('')
  // Loading is derived, not set inside effects: domains are loading until the
  // first fetch settles, and a domain is loading until its own fetch settles.
  const [domainsLoading, setDomainsLoading] = useState(true)
  const [loadedDomainId, setLoadedDomainId] = useState<string | null>(null)
  const loading = domainsLoading || (domainId !== '' && loadedDomainId !== domainId)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [saved, setSaved] = useState<AvailabilityPayload | null>(null)
  const [week, setWeek] = useState<WeekSchedule>({})
  const [settings, setSettings] = useState<BookingSettings | null>(null)
  const [exceptions, setExceptions] = useState<AvailabilityPayload['exceptions']>([])

  const [saving, setSaving] = useState(false)
  const [exceptionBusy, setExceptionBusy] = useState(false)

  const savedWeek = useMemo(() => (saved ? weekFromRules(saved.rules) : {}), [saved])
  const dirty =
    !!saved &&
    !!settings &&
    (!weekEquals(week, savedWeek) || JSON.stringify(settings) !== JSON.stringify(saved.settings))
  const invalid = weekHasProblems(week)
  const canEdit = saved?.canEdit ?? false

  const applyPayload = useCallback((data: AvailabilityPayload) => {
    setSaved(data)
    setWeek(weekFromRules(data.rules))
    setSettings(data.settings)
    setExceptions(data.exceptions)
  }, [])

  // The account's domains first; availability is scoped to one domain.
  useEffect(() => {
    let cancelled = false
    onGetAllAccountDomains()
      .then((res) => {
        if (cancelled) return
        const list = res?.domains ?? []
        setDomains(list)
        if (list.length > 0) setDomainId((prev) => prev || list[0].id)
        setDomainsLoading(false)
      })
      .catch(() => {
        if (cancelled) return
        setLoadError('Failed to load your domains.')
        setDomainsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!domainId) return
    let cancelled = false
    onGetAvailability(domainId)
      .then((res) => {
        if (cancelled) return
        if (res.ok) {
          applyPayload(res.data)
          setLoadError(null)
        } else {
          setLoadError(res.error === 'FORBIDDEN' ? 'You do not have access to this domain.' : 'Failed to load availability.')
        }
      })
      .catch(() => !cancelled && setLoadError('Failed to load availability.'))
      .finally(() => !cancelled && setLoadedDomainId(domainId))
    return () => {
      cancelled = true
    }
  }, [domainId, applyPayload])

  // Warn before closing the tab with unsaved edits.
  useEffect(() => {
    if (!dirty) return
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  const switchDomain = (id: string) => {
    if (dirty && !window.confirm('You have unsaved changes. Discard them and switch domain?')) return
    setDomainId(id)
  }

  const discard = () => {
    if (!saved) return
    setWeek(weekFromRules(saved.rules))
    setSettings(saved.settings)
  }

  const save = async () => {
    if (!settings || !domainId || invalid) return
    setSaving(true)
    try {
      const normalized = normalizeWeek(week)
      const res = await onSaveAvailability(domainId, {
        settings,
        days: WEEKDAY_ORDER.map((weekday) => ({ weekday, intervals: normalized[weekday] ?? [] })),
      })
      if (res.ok) {
        applyPayload(res.data)
        toast.success('Availability saved')
      } else {
        toast.error(errorText(res.error))
      }
    } catch {
      toast.error(errorText())
    } finally {
      setSaving(false)
    }
  }

  // Time off applies immediately; it only refreshes the exception list, never the unsaved draft.
  const mutateExceptions = async (
    run: () => ReturnType<typeof onAddAvailabilityExceptions>,
    success: string
  ): Promise<boolean> => {
    setExceptionBusy(true)
    try {
      const res = await run()
      if (res.ok) {
        setExceptions(res.data.exceptions)
        setSaved((prev) => (prev ? { ...prev, exceptions: res.data.exceptions } : prev))
        toast.success(success)
        return true
      }
      toast.error(errorText(res.error))
      return false
    } catch {
      toast.error(errorText())
      return false
    } finally {
      setExceptionBusy(false)
    }
  }

  const totals = settings ? weekTotals(week, settings.slotMinutes, settings.bufferMinutes) : null
  const timezoneChanged = !!saved && !!settings && saved.settings.timezone !== settings.timezone

  return (
    <>
      <InfoBar />
      <div className="chat-window h-0 w-full flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl p-4 pb-0 sm:p-6 sm:pb-0">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-xl font-bold">Availability</h1>
              <p className="text-sm text-muted-foreground">
                Choose when visitors can book a call with you.
              </p>
            </div>
            {domains.length > 1 && (
              <select
                aria-label="Domain"
                value={domainId}
                onChange={(e) => switchDomain(e.target.value)}
                className="h-9 rounded-md border bg-background px-2 text-sm"
              >
                {domains.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {loadError && (
            <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {loadError}
            </p>
          )}

          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-10 w-1/3" />
              <Skeleton className="h-64 w-full" />
            </div>
          ) : !domainId ? (
            <p className="text-muted-foreground">Create a domain first to configure availability.</p>
          ) : saved && settings ? (
            <>
              {!canEdit && (
                <Notice icon={<Info className="h-4 w-4" />}>
                  You can view this schedule, but only a domain owner can change it.
                </Notice>
              )}
              {canEdit && !saved.configured && (
                <Notice icon={<Info className="h-4 w-4" />}>
                  You&apos;re using the default hours (Mon–Fri, 9 AM – 5 PM). Adjust and save to make this schedule yours.
                </Notice>
              )}
              {totals && totals.openDays === 0 && (
                <Notice tone="warn" icon={<AlertTriangle className="h-4 w-4" />}>
                  Every day is turned off, so visitors can&apos;t book anything right now.
                </Notice>
              )}

              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
                <div className="min-w-0">
                  <Tabs defaultValue="hours">
                    <TabsList className="mb-4">
                      <TabsTrigger value="hours">Weekly hours</TabsTrigger>
                      <TabsTrigger value="timeoff">
                        Time off
                        {exceptions.filter((e) => e.closed).length > 0 && (
                          <span className="ml-1.5 rounded-full bg-muted-foreground/20 px-1.5 text-[10px]">
                            {exceptions.filter((e) => e.closed).length}
                          </span>
                        )}
                      </TabsTrigger>
                    </TabsList>

                    <TabsContent value="hours" className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        {totals && (
                          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                            <Clock className="h-4 w-4" />
                            {totals.openDays} open {totals.openDays === 1 ? 'day' : 'days'} ·{' '}
                            {formatHours(totals.openMinutes)} hrs/week · {totals.slots} slots/week
                          </p>
                        )}
                        {canEdit && (
                          <select
                            aria-label="Quick setup"
                            className="h-9 rounded-md border bg-background px-2 text-sm"
                            value=""
                            onChange={(e) => {
                              const preset = PRESETS.find((p) => p.id === e.target.value)
                              if (preset) setWeek(normalizeWeek(preset.week))
                            }}
                          >
                            <option value="">Quick setup…</option>
                            {PRESETS.map((p) => (
                              <option key={p.id} value={p.id} title={p.description}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <WeeklyHours
                        week={week}
                        onChange={setWeek}
                        slotMinutes={settings.slotMinutes}
                        bufferMinutes={settings.bufferMinutes}
                        readOnly={!canEdit}
                      />
                      <p className="text-xs text-muted-foreground">
                        Need a lunch or prayer break? Use <strong>Add</strong> to give a day a second interval.
                      </p>
                    </TabsContent>

                    <TabsContent value="timeoff">
                      <TimeOff
                        exceptions={exceptions}
                        canEdit={canEdit}
                        busy={exceptionBusy}
                        onAdd={(dates) =>
                          mutateExceptions(() => onAddAvailabilityExceptions(domainId, dates), 'Dates blocked')
                        }
                        onRemove={(ids) =>
                          mutateExceptions(() => onRemoveAvailabilityExceptions(domainId, ids), 'Dates unblocked')
                        }
                      />
                    </TabsContent>
                  </Tabs>
                </div>

                <aside className="space-y-6">
                  <section className="rounded-xl border bg-card p-4">
                    <h2 className="mb-4 text-sm font-semibold">Booking rules</h2>
                    <BookingRules
                      settings={settings}
                      onChange={setSettings}
                      readOnly={!canEdit}
                      timezoneChanged={timezoneChanged}
                    />
                  </section>
                  <section className="rounded-xl border bg-card p-4">
                    <h2 className="mb-3 text-sm font-semibold">What visitors will see</h2>
                    <SlotPreview
                      week={week}
                      slotMinutes={settings.slotMinutes}
                      bufferMinutes={settings.bufferMinutes}
                      timezone={settings.timezone}
                    />
                  </section>
                </aside>
              </div>

              {canEdit && (
                <div
                  className={`sticky bottom-0 -mx-4 mt-6 flex items-center justify-between gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur transition-opacity sm:-mx-6 sm:px-6 ${
                    dirty ? 'opacity-100' : 'pointer-events-none opacity-0'
                  }`}
                  aria-hidden={!dirty}
                >
                  <p className="text-sm text-muted-foreground">
                    {invalid ? 'Fix the highlighted times to save.' : 'You have unsaved changes.'}
                  </p>
                  <div className="flex gap-2">
                    <Button type="button" variant="ghost" onClick={discard} disabled={saving}>
                      Discard
                    </Button>
                    <Button type="button" onClick={save} disabled={saving || invalid || !dirty}>
                      {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      Save changes
                    </Button>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </>
  )
}

function Notice({
  icon,
  tone = 'info',
  children,
}: {
  icon: React.ReactNode
  tone?: 'info' | 'warn'
  children: React.ReactNode
}) {
  return (
    <div
      className={`mb-4 flex items-start gap-2 rounded-lg border p-3 text-sm ${
        tone === 'warn'
          ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200'
          : 'bg-muted/50 text-muted-foreground'
      }`}
    >
      <span className="mt-0.5">{icon}</span>
      <span>{children}</span>
    </div>
  )
}

export default AvailabilityPage
