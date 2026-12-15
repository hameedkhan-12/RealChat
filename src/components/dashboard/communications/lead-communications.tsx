'use client'

import { useState } from 'react'
import { onRetryCommunicationDelivery, onStopLeadFollowUps } from '@/actions/communications'
import {
  DELIVERY_STATUS_LABELS,
  EVENT_TYPE_LABELS,
  maskRecipient,
  type CommunicationChannel,
  type CommunicationDeliveryStatus,
  type CommunicationEventType,
} from '@/lib/communications'

export type DeliveryRow = {
  id: string
  channel: CommunicationChannel
  eventType: CommunicationEventType
  recipient: string
  templateKey: string
  status: CommunicationDeliveryStatus
  providerMessageId: string | null
  attempts: number
  sentAt: string | Date | null
  lastError: string | null
  createdAt: string | Date
}

export type NurtureState = {
  status: 'ACTIVE' | 'STOPPED' | 'COMPLETED'
  step: number
  nextAt: string | Date | null
  stopReason: string | null
} | null

type Props = {
  leadId: string
  deliveries: DeliveryRow[]
  whatsappActive: boolean
  hasPhone: boolean
  nurture?: NurtureState
}

const STOP_REASONS: Record<string, string> = {
  progressed: 'the lead moved on in the pipeline',
  booked: 'they booked a visit',
  replied: 'they replied',
  no_contact: 'there is no phone or email',
  disabled: 'follow-ups were turned off',
  expired: 'they fell too far behind',
  manual: 'a team member stopped them',
}

function format(value: string | Date | null | undefined) {
  if (!value) return '—'
  const d = new Date(value)
  return isNaN(d.getTime()) ? '—' : d.toLocaleString()
}

/**
 * Agent-visible delivery log. Recipients are masked, provider errors are
 * already sanitized by the worker, and provider acceptance is never labelled
 * as final delivery.
 */
export function LeadCommunications({ leadId, deliveries, whatsappActive, hasPhone, nurture: initialNurture = null }: Props) {
  const [rows, setRows] = useState(deliveries)
  const [nurture, setNurture] = useState<NurtureState>(initialNurture)
  const [stopping, setStopping] = useState(false)

  const stopFollowUps = async () => {
    setStopping(true)
    const res = await onStopLeadFollowUps(leadId)
    setStopping(false)
    if (res.ok && nurture) setNurture({ ...nurture, status: 'STOPPED', stopReason: 'manual', nextAt: null })
  }
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const retry = async (id: string) => {
    setBusy(id)
    setMessage(null)
    const res = await onRetryCommunicationDelivery(id)
    if (res?.ok && (res.data as any)?.retried) {
      setRows((prev) =>
        prev.map((row) =>
          row.id === id
            ? { ...row, status: 'PENDING', attempts: 0, lastError: null, sentAt: null }
            : row
        )
      )
      setMessage('Queued for another delivery attempt.')
    } else {
      setMessage('That delivery cannot be retried.')
    }
    setBusy(null)
  }

  const whatsappEligible = whatsappActive && hasPhone

  return (
    <section className="rounded border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-xs font-bold uppercase text-muted-foreground mb-1">
            Communication history
          </h2>
          <p className="text-[11px] text-muted-foreground">
            {leadId} · WhatsApp {whatsappEligible ? 'available' : 'not configured for this contact'}
          </p>
        </div>
      </div>

      {nurture && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded bg-muted/50 px-3 py-2 text-xs">
          <span>
            Automatic follow-ups:{' '}
            {nurture.status === 'ACTIVE'
              ? `${nurture.step} sent${nurture.nextAt ? `, next ${format(nurture.nextAt)}` : ''}`
              : nurture.status === 'COMPLETED'
                ? `all ${nurture.step} sent`
                : `stopped after ${nurture.step}, because ${STOP_REASONS[nurture.stopReason ?? ''] ?? nurture.stopReason ?? 'they were stopped'}`}
          </span>
          {nurture.status === 'ACTIVE' && (
            <button
              type="button"
              className="rounded border px-2 py-0.5 hover:bg-background disabled:opacity-50"
              onClick={() => void stopFollowUps()}
              disabled={stopping}
            >
              {stopping ? 'Stopping…' : 'Stop follow-ups'}
            </button>
          )}
        </div>
      )}

      {message && <p className="mt-3 text-xs text-muted-foreground">{message}</p>}

      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No notifications recorded for this lead.</p>
      ) : (
        <ul className="mt-3 divide-y">
          {rows.map((row) => (
            <li key={row.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-medium">
                  {EVENT_TYPE_LABELS[row.eventType] ?? row.eventType}
                  <span className="ml-2 text-[11px] font-normal text-muted-foreground">
                    {row.channel === 'EMAIL' ? 'Email' : 'WhatsApp'}
                  </span>
                </div>
                <div className="text-[11px] text-muted-foreground truncate">
                  To {maskRecipient(row.recipient)} · created {format(row.createdAt)} · attempts{' '}
                  {row.attempts}
                </div>
                {row.lastError && (
                  <div className="text-[11px] text-destructive">Failure: {row.lastError}</div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`rounded px-2 py-0.5 text-[11px] ${
                    row.status === 'FAILED'
                      ? 'bg-red-100 text-red-700'
                      : row.status === 'SENT'
                        ? 'bg-green-100 text-green-700'
                        : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {DELIVERY_STATUS_LABELS[row.status] ?? row.status}
                </span>
                {row.status === 'FAILED' && (
                  <button
                    type="button"
                    onClick={() => retry(row.id)}
                    disabled={busy === row.id}
                    className="rounded border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
                  >
                    {busy === row.id ? 'Retrying…' : 'Retry'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[11px] text-muted-foreground">
        &ldquo;Accepted by provider&rdquo; means the provider acknowledged the request; delivery and
        read states are updated separately through provider events.
      </p>
    </section>
  )
}
