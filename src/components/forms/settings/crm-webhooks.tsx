'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { WEBHOOK_EVENTS } from '@/lib/webhooks/events'
import {
  onCreateWebhookEndpoint,
  onDeleteWebhookEndpoint,
  onListWebhookEndpoints,
  onRetryWebhookDelivery,
  onRotateWebhookSecret,
  onSendTestWebhook,
  onUpdateWebhookEndpoint,
} from '@/actions/webhooks'
import { PLAN_ERROR_MESSAGES } from '@/lib/plans'

type Delivery = {
  id: string
  eventType: string
  status: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED'
  attempts: number
  lastStatusCode: number | null
  lastError: string | null
  createdAt: Date | string
}
type Endpoint = {
  id: string
  url: string
  description: string | null
  events: string[]
  isActive: boolean
  disabledReason: string | null
  deliveries: Delivery[]
}

const ERRORS: Record<string, string> = {
  WEBHOOK_URL_INVALID: 'That URL is not valid.',
  WEBHOOK_URL_NOT_HTTPS: 'The URL must start with https://.',
  WEBHOOK_URL_PRIVATE: 'The URL must be a public address, not localhost or a private network.',
  WEBHOOK_ENDPOINT_LIMIT: 'You can add up to 10 endpoints.',
  VALIDATION: 'Choose at least one event.',
  ...PLAN_ERROR_MESSAGES,
}
const errorText = (res: { ok: boolean; error?: string }, fallback: string) =>
  (res.error && ERRORS[res.error]) || fallback

const ALL_EVENTS = WEBHOOK_EVENTS.map((e) => e.type)

/** Send leads, bookings and handoffs to an outside CRM as signed webhooks. */
export function CrmWebhooks({ domainId }: { domainId: string }) {
  const [endpoints, setEndpoints] = useState<Endpoint[]>([])
  const [url, setUrl] = useState('')
  const [events, setEvents] = useState<string[]>(ALL_EVENTS)
  const [secret, setSecret] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const res = await onListWebhookEndpoints(domainId)
    if (res.ok) setEndpoints(res.data as Endpoint[])
  }, [domainId])

  useEffect(() => {
    let live = true
    onListWebhookEndpoints(domainId).then((res) => {
      if (live && res.ok) setEndpoints(res.data as Endpoint[])
    })
    return () => {
      live = false
    }
  }, [domainId])

  const run = async (key: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string, fallback: string) => {
    setBusy(key)
    setMessage(null)
    const res = await fn()
    setMessage(res.ok ? done : errorText(res, fallback))
    setBusy(null)
    await refresh()
    return res
  }

  const add = async () => {
    setBusy('add')
    setMessage(null)
    const res = await onCreateWebhookEndpoint(domainId, { url, events: events as never })
    setBusy(null)
    if (!res.ok) return setMessage(errorText(res, 'Could not add the endpoint.'))
    setSecret(res.data.secret)
    setUrl('')
    await refresh()
  }

  const test = async (endpointId: string) => {
    setBusy(`test:${endpointId}`)
    setMessage(null)
    const res = await onSendTestWebhook(domainId, endpointId)
    setBusy(null)
    if (!res.ok) setMessage('Could not send the test event.')
    else if (res.data.ok) setMessage(`Test event delivered (HTTP ${res.data.statusCode}).`)
    else setMessage(`Test event failed: ${res.data.statusCode ? `HTTP ${res.data.statusCode}` : res.data.error}.`)
    await refresh()
  }

  const toggleEvent = (list: string[], type: string, on: boolean) =>
    on ? [...new Set([...list, type])] : list.filter((t) => t !== type)

  return (
    <section className="flex flex-col gap-4" aria-labelledby="crm-webhooks-title">
      <div>
        <h3 id="crm-webhooks-title" className="text-lg font-semibold">CRM integration</h3>
        <p className="text-sm text-muted-foreground">
          Send new leads, stage changes, bookings and handoffs to your CRM, Zapier or Make. Each request is a signed
          HTTPS POST; failed ones are retried for about two days.
        </p>
      </div>

      {secret && (
        <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-medium">Signing secret (shown once)</p>
          <code className="break-all">{secret}</code>
          <p className="mt-1 text-xs text-muted-foreground">Store it in your receiver to verify the X-RealChat-Signature header.</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setSecret(null)}>
            I saved it
          </Button>
        </div>
      )}

      {endpoints.map((ep) => (
        <div key={ep.id} className="rounded-md border p-3 text-sm" data-testid="webhook-endpoint">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-medium">{ep.url}</p>
              <p className="text-xs text-muted-foreground">{ep.events.join(', ')}</p>
            </div>
            <Badge variant={ep.isActive ? 'default' : 'secondary'}>
              {ep.isActive ? 'Active' : ep.disabledReason ? 'Stopped after failures' : 'Paused'}
            </Badge>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void test(ep.id)}>
              Send test
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy !== null}
              onClick={() => run(`toggle:${ep.id}`, () => onUpdateWebhookEndpoint(domainId, ep.id, { isActive: !ep.isActive }),
                ep.isActive ? 'Endpoint paused.' : 'Endpoint resumed.', 'Could not update the endpoint.')}>
              {ep.isActive ? 'Pause' : 'Resume'}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy !== null}
              onClick={async () => {
                const res = await onRotateWebhookSecret(domainId, ep.id)
                if (res.ok) setSecret(res.data.secret)
                else setMessage('Could not rotate the secret.')
              }}>
              New secret
            </Button>
            <Button type="button" size="sm" variant="destructive" disabled={busy !== null}
              onClick={() => run(`delete:${ep.id}`, () => onDeleteWebhookEndpoint(domainId, ep.id), 'Endpoint removed.', 'Could not remove the endpoint.')}>
              Remove
            </Button>
          </div>
          {ep.deliveries.length > 0 && (
            <ul className="mt-3 space-y-1" aria-label="Recent deliveries">
              {ep.deliveries.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 text-xs">
                  <span>
                    {d.eventType} · {new Date(d.createdAt).toLocaleString()}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={d.status === 'FAILED' ? 'text-red-600' : d.status === 'SUCCEEDED' ? 'text-emerald-700' : 'text-muted-foreground'}>
                      {d.status === 'SUCCEEDED' ? `Delivered (${d.lastStatusCode})` : d.status === 'FAILED' ? `Failed: ${d.lastError ?? d.lastStatusCode}` : `Retrying (attempt ${d.attempts})`}
                    </span>
                    {d.status === 'FAILED' && d.eventType !== 'ping' && (
                      <button type="button" className="underline" disabled={busy !== null}
                        onClick={() => run(`retry:${d.id}`, () => onRetryWebhookDelivery(domainId, d.id), 'Delivery queued again.', 'Could not retry.')}>
                        Retry
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}

      <div className="flex flex-col gap-3 rounded-md border p-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="webhook-url">Endpoint URL</Label>
          <Input id="webhook-url" type="url" placeholder="https://your-crm.example.com/realchat" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">Events</legend>
          {WEBHOOK_EVENTS.map((e) => (
            <div key={e.type} className="flex items-start gap-2">
              <Checkbox id={`ev-${e.type}`} checked={events.includes(e.type)} onCheckedChange={(on) => setEvents((list) => toggleEvent(list, e.type, on === true))} />
              <Label htmlFor={`ev-${e.type}`} className="font-normal">
                {e.label} <span className="text-xs text-muted-foreground">({e.type}) {e.help}</span>
              </Label>
            </div>
          ))}
        </fieldset>
        <div className="flex items-center gap-3">
          <Button type="button" onClick={() => void add()} disabled={busy !== null || !url.trim() || events.length === 0}>
            {busy === 'add' ? 'Adding…' : 'Add endpoint'}
          </Button>
        </div>
      </div>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
    </section>
  )
}
