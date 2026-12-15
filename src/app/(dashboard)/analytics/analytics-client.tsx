'use client'

import { useCallback, useState } from 'react'
import { onGetAnalytics } from '@/actions/analytics'
import type { ActionResult } from '@/lib/action'

type ReportRow = {
  key: string
  leads: number
  qualified: number
  siteVisitsScheduled: number
  siteVisitsCompleted: number
  converted: number
  lost: number
  conversionRate: number
}

type ProjectRow = {
  projectId: string
  name: string
  conversations: number
  leads: number
  qualified: number
  siteVisitsScheduled: number
  converted: number
  lost: number
  conversionRate: number
}

type LandingRow = {
  path: string
  conversations: number
  leads: number
  qualified: number
  converted: number
}

type AnalyticsData = {
  range: { preset: string; from: string; to: string; timezone: string; label: string }
  touch: 'first' | 'last'
  overview: {
    conversations: number
    capturedLeads: number
    qualifiedLeads: number
    siteVisitsScheduled: number
    siteVisitsCompleted: number
    convertedLeads: number
    lostLeads: number
    conversionRate: number
  }
  bySource: ReportRow[]
  byMedium: ReportRow[]
  byCampaign: ReportRow[]
  campaignOptions: string[]
  projects: ProjectRow[]
  landingPages: LandingRow[]
}

type Props = {
  domainId: string
  initial: ActionResult<AnalyticsData> | null
}

const PRESETS: { value: string; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'last7', label: 'Last 7 days' },
  { value: 'last30', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
  { value: 'custom', label: 'Custom' },
]

function pct(value: number) {
  return `${value.toFixed(1)}%`
}

function formatRange(from: string, to: string, timezone: string) {
  const fmt = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: timezone,
    })
  // `to` is exclusive; show the last included day.
  const end = new Date(new Date(to).getTime() - 1)
  return `${fmt(from)} – ${fmt(end.toISOString())}`
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-xs">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold mt-1">{value}</p>
      {hint && <p className="text-xs text-muted-foreground mt-1">{hint}</p>}
    </div>
  )
}

function ReportTable({
  title,
  dimension,
  rows,
  empty,
}: {
  title: string
  dimension: string
  rows: ReportRow[]
  empty: string
}) {
  return (
    <section className="rounded-lg border bg-card overflow-hidden">
      <div className="px-4 py-3 border-b">
        <h2 className="font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">
          Captured-lead cohort grouped by {dimension}. Conversion rate = converted / captured.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="text-left px-4 py-2 font-medium">{dimension}</th>
                <th className="text-right px-4 py-2 font-medium">Leads</th>
                <th className="text-right px-4 py-2 font-medium">Qualified</th>
                <th className="text-right px-4 py-2 font-medium">Visits booked</th>
                <th className="text-right px-4 py-2 font-medium">Visits done</th>
                <th className="text-right px-4 py-2 font-medium">Converted</th>
                <th className="text-right px-4 py-2 font-medium">Lost</th>
                <th className="text-right px-4 py-2 font-medium">Conv. rate</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.key}
                  className="border-t"
                >
                  <td className="px-4 py-2">{row.key}</td>
                  <td className="px-4 py-2 text-right">{row.leads}</td>
                  <td className="px-4 py-2 text-right">{row.qualified}</td>
                  <td className="px-4 py-2 text-right">{row.siteVisitsScheduled}</td>
                  <td className="px-4 py-2 text-right">{row.siteVisitsCompleted}</td>
                  <td className="px-4 py-2 text-right">{row.converted}</td>
                  <td className="px-4 py-2 text-right">{row.lost}</td>
                  <td className="px-4 py-2 text-right">{pct(row.conversionRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function AnalyticsClient({ domainId, initial }: Props) {
  const [data, setData] = useState<AnalyticsData | null>(
    initial && initial.ok ? (initial.data as AnalyticsData) : null
  )
  const [error, setError] = useState<string | null>(
    initial && !initial.ok ? initial.error : null
  )
  const [loading, setLoading] = useState(false)
  const [preset, setPreset] = useState(data?.range.preset ?? 'last30')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [touch, setTouch] = useState<'first' | 'last'>(data?.touch ?? 'last')
  const [campaign, setCampaign] = useState('')

  const load = useCallback(
    async (next: { preset: string; from?: string; to?: string; touch: 'first' | 'last'; campaign?: string }) => {
      if (!domainId) return
      setLoading(true)
      setError(null)
      const res = await onGetAnalytics(domainId, {
        preset: next.preset as any,
        from: next.from || undefined,
        to: next.to || undefined,
        touch: next.touch,
        campaign: next.campaign || undefined,
      })
      if (res?.ok) {
        setData(res.data as AnalyticsData)
      } else {
        setError((res as any)?.error || 'Could not load analytics.')
      }
      setLoading(false)
    },
    [domainId]
  )

  const applyPreset = (value: string) => {
    setPreset(value)
    if (value === 'custom') {
      if (from && to) void load({ preset: value, from, to, touch, campaign })
      return
    }
    void load({ preset: value, touch, campaign })
  }

  const setTouchMode = (value: 'first' | 'last') => {
    setTouch(value)
    void load({ preset, from: preset === 'custom' ? from : undefined, to: preset === 'custom' ? to : undefined, touch: value, campaign })
  }

  const setCampaignFilter = (value: string) => {
    setCampaign(value)
    void load({ preset, from: preset === 'custom' ? from : undefined, to: preset === 'custom' ? to : undefined, touch, campaign: value })
  }

  if (!domainId) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        Select a domain to view attribution analytics.
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="p-6">
        <div className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {error === 'FORBIDDEN' || error === 'INSUFFICIENT_ROLE'
            ? 'Attribution analytics is available to the workspace owner.'
            : error}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">
            {data
              ? `${formatRange(data.range.from, data.range.to, data.range.timezone)} · ${data.range.timezone}`
              : 'No reporting period'}
            {data ? ` · ${data.touch === 'first' ? 'first touch' : 'last touch'}` : ''}
          </p>
        </div>
        <button
          onClick={() =>
            void load({
              preset,
              from: preset === 'custom' ? from : undefined,
              to: preset === 'custom' ? to : undefined,
              touch,
              campaign,
            })
          }
          disabled={loading}
          className="inline-flex h-9 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium shadow-xs transition-colors hover:bg-accent disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground space-y-1">
        <p>
          <strong className="text-foreground">Reporting period:</strong>{' '}
          {data ? formatRange(data.range.from, data.range.to, data.range.timezone) : '—'} in the
          workspace timezone. Days are half-open local days, converted to UTC for the query.
        </p>
        <p>
          <strong className="text-foreground">Denominators:</strong> attribution tables use leads
          captured in the period; conversion rate = converted leads / captured leads. Overview
          counts distinct leads that reached each event in the period. Conversations are widget
          sessions started in the period.
        </p>
        <p>
          Attribution is first-party UTM / referrer / landing-page data. This view does not include
          ad spend, ROAS or revenue claims, and unknown or missing attribution is shown as
          Unattributed or Direct rather than silently dropped.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap gap-1">
          {PRESETS.map((option) => (
            <button
              key={option.value}
              onClick={() => applyPreset(option.value)}
              className={`px-3 py-1.5 text-sm rounded border transition-colors ${
                preset === option.value
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'hover:bg-muted'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

        {preset === 'custom' && (
          <div className="flex items-end gap-2">
            <label className="text-xs text-muted-foreground">
              From
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="block mt-1 border rounded px-2 py-1.5 text-sm bg-background"
              />
            </label>
            <label className="text-xs text-muted-foreground">
              To
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="block mt-1 border rounded px-2 py-1.5 text-sm bg-background"
              />
            </label>
            <button
              onClick={() => from && to && load({ preset, from, to, touch, campaign })}
              disabled={!from || !to || loading}
              className="px-3 py-1.5 text-sm rounded border hover:bg-muted disabled:opacity-50"
            >
              Apply
            </button>
          </div>
        )}

        <div className="flex items-center gap-1 rounded border p-1">
          <button
            onClick={() => setTouchMode('first')}
            className={`px-2 py-1 text-xs rounded ${touch === 'first' ? 'bg-primary text-primary-foreground' : ''}`}
          >
            First touch
          </button>
          <button
            onClick={() => setTouchMode('last')}
            className={`px-2 py-1 text-xs rounded ${touch === 'last' ? 'bg-primary text-primary-foreground' : ''}`}
          >
            Last touch
          </button>
        </div>

        <label className="text-xs text-muted-foreground">
          Campaign
          <select
            value={campaign}
            onChange={(e) => setCampaignFilter(e.target.value)}
            className="block mt-1 border rounded px-2 py-1.5 text-sm bg-background min-w-40"
          >
            <option value="">All campaigns</option>
            {(data?.campaignOptions ?? []).map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && data && (
        <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {error}
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Conversations" value={String(data.overview.conversations)} />
            <Stat label="Captured leads" value={String(data.overview.capturedLeads)} />
            <Stat label="Qualified" value={String(data.overview.qualifiedLeads)} />
            <Stat
              label="Converted"
              value={String(data.overview.convertedLeads)}
              hint={`${pct(data.overview.conversionRate)} of captured leads`}
            />
            <Stat label="Site visits booked" value={String(data.overview.siteVisitsScheduled)} />
            <Stat label="Site visits completed" value={String(data.overview.siteVisitsCompleted)} />
            <Stat label="Lost" value={String(data.overview.lostLeads)} />
            <Stat
              label="Conversion rate"
              value={pct(data.overview.conversionRate)}
              hint="Converted / captured"
            />
          </div>

          <ReportTable
            title="Leads by source"
            dimension="Source"
            rows={data.bySource}
            empty="No leads captured in this period."
          />
          <ReportTable
            title="Leads by medium"
            dimension="Medium"
            rows={data.byMedium}
            empty="No leads captured in this period."
          />
          <ReportTable
            title="Leads by campaign"
            dimension="Campaign"
            rows={data.byCampaign}
            empty="No leads captured in this period."
          />

          <section className="rounded-lg border bg-card overflow-hidden">
            <div className="px-4 py-3 border-b">
              <h2 className="font-semibold">Projects</h2>
              <p className="text-xs text-muted-foreground">
                Conversations and captured leads associated with each project. Leads without a
                project are kept as Unassigned.
              </p>
            </div>
            {data.projects.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No conversations in this period.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">Project</th>
                      <th className="text-right px-4 py-2 font-medium">Conversations</th>
                      <th className="text-right px-4 py-2 font-medium">Leads</th>
                      <th className="text-right px-4 py-2 font-medium">Qualified</th>
                      <th className="text-right px-4 py-2 font-medium">Visits booked</th>
                      <th className="text-right px-4 py-2 font-medium">Converted</th>
                      <th className="text-right px-4 py-2 font-medium">Lost</th>
                      <th className="text-right px-4 py-2 font-medium">Conv. rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.projects.map((row) => (
                      <tr
                        key={row.projectId}
                        className="border-t"
                      >
                        <td className="px-4 py-2">{row.name}</td>
                        <td className="px-4 py-2 text-right">{row.conversations}</td>
                        <td className="px-4 py-2 text-right">{row.leads}</td>
                        <td className="px-4 py-2 text-right">{row.qualified}</td>
                        <td className="px-4 py-2 text-right">{row.siteVisitsScheduled}</td>
                        <td className="px-4 py-2 text-right">{row.converted}</td>
                        <td className="px-4 py-2 text-right">{row.lost}</td>
                        <td className="px-4 py-2 text-right">{pct(row.conversionRate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-lg border bg-card overflow-hidden">
            <div className="px-4 py-3 border-b">
              <h2 className="font-semibold">Landing pages</h2>
              <p className="text-xs text-muted-foreground">
                Normalized path of the page where the widget session started (no query strings).
              </p>
            </div>
            {data.landingPages.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No conversations in this period.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">Landing page</th>
                      <th className="text-right px-4 py-2 font-medium">Conversations</th>
                      <th className="text-right px-4 py-2 font-medium">Leads</th>
                      <th className="text-right px-4 py-2 font-medium">Qualified</th>
                      <th className="text-right px-4 py-2 font-medium">Converted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.landingPages.map((row) => (
                      <tr
                        key={row.path}
                        className="border-t"
                      >
                        <td className="px-4 py-2">{row.path}</td>
                        <td className="px-4 py-2 text-right">{row.conversations}</td>
                        <td className="px-4 py-2 text-right">{row.leads}</td>
                        <td className="px-4 py-2 text-right">{row.qualified}</td>
                        <td className="px-4 py-2 text-right">{row.converted}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
