'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  onCompleteEmbeddedSignup,
  onDisableWhatsApp,
  onListWhatsAppNumbers,
  onRetryWhatsAppRegistration,
  onSetDefaultWhatsAppNumber,
} from '@/actions/communications'
import { onSyncWhatsAppTemplates } from '@/actions/whatsapp-templates'
import { planErrorText } from '@/lib/plans'

type FacebookSdk = {
  init: (options: Record<string, unknown>) => void
  login: (callback: (response: { authResponse?: { code?: string } }) => void, options: Record<string, unknown>) => void
}

declare global {
  interface Window {
    FB?: FacebookSdk
    fbAsyncInit?: () => void
  }
}

type NumberView = {
  id: string
  phoneNumberId: string
  displayPhoneNumber: string | null
  verifiedName: string | null
  qualityRating: string | null
  onboardedVia: string
  isDefault: boolean
  isActive: boolean
  lastError: string | null
}

type SessionInfo = { phoneNumberId: string; businessAccountId: string; businessId: string | null }

const APP_ID = process.env.NEXT_PUBLIC_META_APP_ID
const CONFIG_ID = process.env.NEXT_PUBLIC_WHATSAPP_ES_CONFIG_ID
// Keep in step with WHATSAPP_GRAPH_VERSION on the server.
const SDK_VERSION = 'v25.0'

let sdkPromise: Promise<FacebookSdk> | null = null

function loadFacebookSdk(appId: string): Promise<FacebookSdk> {
  if (window.FB) return Promise.resolve(window.FB)
  sdkPromise ??= new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version: SDK_VERSION })
      resolve(window.FB!)
    }
    const script = document.createElement('script')
    script.src = 'https://connect.facebook.net/en_US/sdk.js'
    script.async = true
    script.defer = true
    script.crossOrigin = 'anonymous'
    script.onerror = () => {
      sdkPromise = null
      reject(new Error('Could not load the Facebook SDK'))
    }
    document.body.appendChild(script)
  })
  return sdkPromise
}

function isFacebookOrigin(origin: string) {
  try {
    const host = new URL(origin).hostname
    return host === 'facebook.com' || host.endsWith('.facebook.com')
  } catch {
    return false
  }
}

const errorText = (res: unknown, fallback: string) => {
  const error = (res as { error?: string } | undefined)?.error
  return planErrorText(error) ?? error ?? fallback
}

/** Connected numbers plus self-serve onboarding through Meta's Embedded Signup. */
export function WhatsAppNumbers({ domainId }: { domainId: string }) {
  const [numbers, setNumbers] = useState<NumberView[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pins, setPins] = useState<Record<string, string>>({})
  // Meta delivers the code (login callback) and the chosen number (message
  // event) separately and in either order.
  const pending = useRef<{ code?: string; session?: SessionInfo }>({})

  const refresh = useCallback(async () => {
    const res = await onListWhatsAppNumbers(domainId)
    if (res.ok) setNumbers(res.data as NumberView[])
  }, [domainId])

  useEffect(() => {
    let live = true
    onListWhatsAppNumbers(domainId).then((res) => {
      if (live && res.ok) setNumbers(res.data as NumberView[])
    })
    return () => {
      live = false
    }
  }, [domainId])

  const finish = useCallback(async () => {
    const { code, session } = pending.current
    if (!code || !session) return
    pending.current = {}
    setBusy('signup')
    setMessage('Connecting your number…')
    const res = await onCompleteEmbeddedSignup(domainId, { code, ...session })
    if (res.ok) {
      setMessage(
        res.data.registered
          ? `Connected ${res.data.displayPhoneNumber ?? res.data.phoneNumberId}.`
          : `Number added, but Meta refused registration: ${res.data.registrationError}. Enter the number's existing two-step PIN below.`
      )
    } else {
      setMessage(errorText(res, 'Could not finish the signup'))
    }
    setBusy(null)
    await refresh()
  }, [domainId, refresh])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isFacebookOrigin(event.origin)) return
      let data: { type?: string; event?: string; data?: Record<string, string> }
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data
      } catch {
        return
      }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return
      if (data.event?.startsWith('FINISH') && data.data?.phone_number_id && data.data?.waba_id) {
        pending.current.session = {
          phoneNumberId: data.data.phone_number_id,
          businessAccountId: data.data.waba_id,
          businessId: data.data.business_id ?? null,
        }
        void finish()
      } else if (data.event === 'CANCEL' || data.event === 'ERROR') {
        pending.current = {}
        setBusy(null)
        setMessage(data.data?.error_message ? `Signup stopped: ${data.data.error_message}` : 'Signup cancelled.')
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [finish])

  const connect = async () => {
    if (!APP_ID || !CONFIG_ID) return
    setMessage(null)
    setBusy('signup')
    try {
      const FB = await loadFacebookSdk(APP_ID)
      FB.login(
        (response) => {
          const code = response.authResponse?.code
          if (!code) {
            setBusy(null)
            return
          }
          pending.current.code = code
          void finish()
        },
        {
          config_id: CONFIG_ID,
          response_type: 'code',
          override_default_response_type: true,
          extras: { setup: {} },
        }
      )
    } catch (error) {
      setBusy(null)
      setMessage(error instanceof Error ? error.message : 'Could not start the signup')
    }
  }

  const run = async (key: string, fn: () => Promise<{ ok: boolean }>, done: string) => {
    setBusy(key)
    setMessage(null)
    const res = await fn()
    setMessage(res.ok ? done : errorText(res, 'Something went wrong'))
    setBusy(null)
    await refresh()
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {APP_ID && CONFIG_ID ? (
          <button
            type="button"
            onClick={connect}
            disabled={busy !== null}
            className="rounded border bg-foreground px-3 py-2 text-sm text-background disabled:opacity-50"
          >
            {busy === 'signup' ? 'Connecting…' : 'Connect a WhatsApp number'}
          </button>
        ) : (
          <p className="text-xs text-muted-foreground">
            Self-serve signup needs NEXT_PUBLIC_META_APP_ID and NEXT_PUBLIC_WHATSAPP_ES_CONFIG_ID.
          </p>
        )}
        {numbers.length > 0 && (
          <button
            type="button"
            onClick={() =>
              run('sync', () => onSyncWhatsAppTemplates(domainId), 'Templates synced from Meta.')
            }
            disabled={busy !== null}
            className="rounded border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
          >
            {busy === 'sync' ? 'Syncing…' : 'Sync templates'}
          </button>
        )}
      </div>

      {numbers.length > 0 && (
        <ul className="divide-y rounded border">
          {numbers.map((n) => (
            <li key={n.id} className="flex flex-col gap-2 p-3 text-sm md:flex-row md:items-center md:justify-between">
              <div>
                <p className="font-medium">
                  {n.verifiedName ?? n.displayPhoneNumber ?? n.phoneNumberId}
                  {n.isDefault && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs">Default</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {n.displayPhoneNumber ?? n.phoneNumberId} · {n.isActive ? 'Active' : 'Inactive'}
                  {n.qualityRating ? ` · Quality ${n.qualityRating}` : ''}
                  {n.onboardedVia === 'EMBEDDED_SIGNUP' ? ' · Embedded Signup' : ' · Manual'}
                </p>
                {n.lastError && <p className="text-xs text-destructive">{n.lastError}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!n.isActive && n.lastError && (
                  <>
                    <input
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="6-digit PIN"
                      aria-label="Two-step verification PIN"
                      className="w-28 rounded border bg-background px-2 py-1"
                      value={pins[n.id] ?? ''}
                      onChange={(e) => setPins((p) => ({ ...p, [n.id]: e.target.value.replace(/\D/g, '') }))}
                    />
                    <button
                      type="button"
                      disabled={busy !== null || (pins[n.id] ?? '').length !== 6}
                      onClick={() =>
                        run(n.id, () => onRetryWhatsAppRegistration(domainId, n.id, pins[n.id]), 'Number registered.')
                      }
                      className="rounded border px-2 py-1 hover:bg-muted disabled:opacity-50"
                    >
                      Register
                    </button>
                  </>
                )}
                {n.isActive && !n.isDefault && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => run(n.id, () => onSetDefaultWhatsAppNumber(domainId, n.id), 'Default number changed.')}
                    className="rounded border px-2 py-1 hover:bg-muted disabled:opacity-50"
                  >
                    Make default
                  </button>
                )}
                {n.isActive && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => run(n.id, () => onDisableWhatsApp(domainId, n.id), 'Number disabled.')}
                    className="rounded border px-2 py-1 hover:bg-muted disabled:opacity-50"
                  >
                    Disable
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
    </div>
  )
}
