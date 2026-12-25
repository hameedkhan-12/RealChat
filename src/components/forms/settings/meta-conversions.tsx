'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import {
  onDisconnectMetaConversions,
  onGetMetaConversions,
  onSaveMetaConversions,
  onSendMetaTestEvent,
} from '@/actions/ads'

type Status = {
  pixelId: string
  testEventCode: string | null
  isActive: boolean
  lastSentAt: Date | string | null
  lastError: string | null
  lastErrorAt: Date | string | null
  last7Days: Record<string, number>
}

const ERRORS: Record<string, string> = {
  META_TOKEN_REQUIRED: 'Paste the access token from Events Manager.',
  META_TOKEN_INVALID: 'That access token looks too short.',
  VALIDATION: 'Check the pixel ID (digits only) and the test code.',
}
const when = (d: Date | string | null) => (d ? new Date(d).toLocaleString() : 'never')

/**
 * Tell Meta which chats became site visits and sales (Conversions API), so
 * Facebook and Instagram ads optimise for buyers instead of form-fillers.
 */
export function MetaConversions({ domainId }: { domainId: string }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [pixelId, setPixelId] = useState('')
  const [token, setToken] = useState('')
  const [testCode, setTestCode] = useState('')
  const [active, setActive] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const apply = (s: Status | null) => {
    setStatus(s)
    setPixelId(s?.pixelId ?? '')
    setTestCode(s?.testEventCode ?? '')
    setActive(s?.isActive ?? true)
    setToken('')
  }

  useEffect(() => {
    let live = true
    onGetMetaConversions(domainId).then((res) => {
      if (!live) return
      if (res.ok) apply(res.data as Status | null)
      setLoaded(true)
    })
    return () => {
      live = false
    }
  }, [domainId])

  const reload = async () => {
    const res = await onGetMetaConversions(domainId)
    if (res.ok) apply(res.data as Status | null)
  }

  const save = async () => {
    setBusy('save')
    setMessage(null)
    const res = await onSaveMetaConversions(domainId, { pixelId, accessToken: token || undefined, testEventCode: testCode, isActive: active })
    setBusy(null)
    if (!res.ok) return setMessage(ERRORS[res.error] ?? 'Could not save. Try again.')
    setMessage(active ? 'Saved. New leads, visits and sales go to Meta within a few minutes.' : 'Saved. Reporting is paused.')
    await reload()
  }

  const test = async () => {
    setBusy('test')
    setMessage(null)
    const res = await onSendMetaTestEvent(domainId, testCode)
    setBusy(null)
    if (!res.ok) return setMessage('Enter the test code from Events Manager → Test events first.')
    setMessage(
      res.data.ok
        ? 'Meta received the test event. Look under Test events in Events Manager.'
        : `Meta refused the test event: ${res.data.error}`
    )
  }

  const disconnect = async () => {
    setBusy('off')
    setMessage(null)
    const res = await onDisconnectMetaConversions(domainId)
    setBusy(null)
    if (!res.ok) return setMessage('Could not disconnect. Try again.')
    apply(null)
    setMessage('Disconnected. The access token was deleted.')
  }

  const counts = status?.last7Days ?? {}

  return (
    <section className="flex flex-col gap-4" aria-labelledby="meta-capi-title">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id="meta-capi-title" className="text-lg font-semibold">Meta ads feedback</h3>
          <p className="text-sm text-muted-foreground">
            Tell Facebook and Instagram which chats became leads, site visits and sales, so your ads look for more people
            like your buyers. Only hashed phone and email are sent, and only for chats that came from the website.
          </p>
        </div>
        {status && (
          <Badge variant={status.isActive ? (status.lastError ? 'destructive' : 'default') : 'secondary'}>
            {!status.isActive ? 'Paused' : status.lastError ? 'Needs attention' : 'On'}
          </Badge>
        )}
      </div>

      {loaded && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="meta-pixel">Pixel (dataset) ID</Label>
            <Input id="meta-pixel" inputMode="numeric" value={pixelId} onChange={(e) => setPixelId(e.target.value)} placeholder="e.g. 123456789012345" />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="meta-token">Access token</Label>
            <Input
              id="meta-token"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={status ? 'Saved. Paste a new one to replace it' : 'From Events Manager → Settings'}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="meta-test">Test event code (optional)</Label>
            <Input id="meta-test" value={testCode} onChange={(e) => setTestCode(e.target.value)} placeholder="e.g. TEST12345" />
            <p className="text-xs text-muted-foreground">While this is set, events show only under Test events. Clear it to go live.</p>
          </div>
          <label className="flex items-center gap-2 self-center text-sm">
            <Checkbox checked={active} onCheckedChange={(v) => setActive(v === true)} />
            Send events to Meta
          </label>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy !== null || !pixelId} onClick={() => void save()}>
          {status ? 'Save' : 'Connect'}
        </Button>
        {status && (
          <>
            <Button type="button" size="sm" variant="outline" disabled={busy !== null || !testCode} onClick={() => void test()}>
              Send test event
            </Button>
            <Button type="button" size="sm" variant="destructive" disabled={busy !== null} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          </>
        )}
      </div>

      {message && <p role="status" className="text-sm">{message}</p>}

      {status && (
        <div className="rounded-md border p-3 text-xs text-muted-foreground">
          <p>Last sent: {when(status.lastSentAt)}</p>
          <p>
            Last 7 days: {counts.SENT ?? 0} sent, {(counts.PENDING ?? 0) + (counts.PROCESSING ?? 0)} waiting,{' '}
            {counts.SKIPPED ?? 0} skipped (no phone or email, or too old), {counts.FAILED ?? 0} failed
          </p>
          {status.lastError && (
            <p className="mt-1 text-red-700">
              Last error ({when(status.lastErrorAt)}): {status.lastError}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
