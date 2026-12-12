'use client'

import { useState } from 'react'
import {
  onSaveWhatsAppConfig,
  onDisableWhatsApp,
  onUpdateNotificationSettings,
} from '@/actions/communications'

type NotificationValues = {
  notificationEmails: string[]
  whatsappLeadRecipients: string[]
  notifyNewLeadEmail: boolean
  notifyNewLeadWhatsApp: boolean
  notifyLeadAssigned: boolean
  notifyFollowUpReminders: boolean
  sendVisitorConfirmation: boolean
}

type WhatsAppView = {
  isActive: boolean
  phoneNumberId: string
  businessAccountId: string | null
  displayPhoneNumber: string | null
} | null

type Props = {
  domainId: string
  role: 'OWNER' | 'AGENT'
  notifications: NotificationValues
  whatsapp: WhatsAppView
}

const TOGGLES: Array<{ key: keyof NotificationValues; label: string; help?: string }> = [
  { key: 'notifyNewLeadEmail', label: 'New lead email' },
  { key: 'notifyNewLeadWhatsApp', label: 'New lead WhatsApp alert' },
  { key: 'notifyLeadAssigned', label: 'Lead assignment email' },
  { key: 'notifyFollowUpReminders', label: 'Follow-up reminders' },
  {
    key: 'sendVisitorConfirmation',
    label: 'Visitor confirmation email',
    help: 'Only sent when the visitor provided an email address.',
  },
]

export function CommunicationSettings({ domainId, role, notifications, whatsapp }: Props) {
  const [values, setValues] = useState(notifications)
  const [wa, setWa] = useState({
    phoneNumberId: whatsapp?.phoneNumberId ?? '',
    businessAccountId: whatsapp?.businessAccountId ?? '',
    displayPhoneNumber: whatsapp?.displayPhoneNumber ?? '',
    accessToken: '',
  })
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const isOwner = role === 'OWNER'

  const saveNotifications = async () => {
    setBusy('notifications')
    setMessage(null)
    const res = await onUpdateNotificationSettings(domainId, {
      ...values,
      notificationEmails: values.notificationEmails
        .map((v) => v.trim())
        .filter(Boolean),
      whatsappLeadRecipients: values.whatsappLeadRecipients
        .map((v) => v.trim())
        .filter(Boolean),
    })
    setMessage(res?.ok ? 'Notification preferences saved.' : (res as any)?.error || 'Could not save')
    setBusy(null)
  }

  const saveWhatsApp = async () => {
    setBusy('whatsapp')
    setMessage(null)
    const res = await onSaveWhatsAppConfig(domainId, {
      phoneNumberId: wa.phoneNumberId.trim(),
      businessAccountId: wa.businessAccountId.trim() || null,
      displayPhoneNumber: wa.displayPhoneNumber.trim() || null,
      accessToken: wa.accessToken.trim(),
    })
    setMessage(res?.ok ? 'WhatsApp configured and enabled.' : (res as any)?.error || 'Could not save')
    if (res?.ok) setWa((prev) => ({ ...prev, accessToken: '' }))
    setBusy(null)
  }

  const disableWhatsApp = async () => {
    setBusy('whatsapp')
    setMessage(null)
    const res = await onDisableWhatsApp(domainId)
    setMessage(res?.ok ? 'WhatsApp disabled.' : (res as any)?.error || 'Could not disable')
    setBusy(null)
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="font-bold text-xl">Notifications</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Defaults: lead, assignment and reminder emails on; visitor confirmation and WhatsApp
          alerts off. Disabled preferences never block lead creation.
        </p>
      </div>

      {!isOwner && (
        <p className="text-sm text-muted-foreground">
          Only the workspace owner can change notification preferences or provider credentials.
        </p>
      )}

      <fieldset disabled={!isOwner} className="grid gap-4 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Sales email recipients</span>
          <input
            className="rounded border bg-background px-3 py-2"
            value={values.notificationEmails.join(', ')}
            onChange={(e) =>
              setValues((prev) => ({
                ...prev,
                notificationEmails: e.target.value.split(',').map((v) => v.trim()),
              }))
            }
            placeholder="sales@example.com, manager@example.com"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">WhatsApp lead recipients (E.164)</span>
          <input
            className="rounded border bg-background px-3 py-2"
            value={values.whatsappLeadRecipients.join(', ')}
            onChange={(e) =>
              setValues((prev) => ({
                ...prev,
                whatsappLeadRecipients: e.target.value.split(',').map((v) => v.trim()),
              }))
            }
            placeholder="+14155550100"
          />
        </label>
        {TOGGLES.map((toggle) => (
          <label key={toggle.key} className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={Boolean(values[toggle.key])}
              onChange={(e) => setValues((prev) => ({ ...prev, [toggle.key]: e.target.checked }))}
            />
            <span>
              {toggle.label}
              {toggle.help && (
                <span className="block text-xs text-muted-foreground">{toggle.help}</span>
              )}
            </span>
          </label>
        ))}
        <div className="md:col-span-2">
          <button
            type="button"
            onClick={saveNotifications}
            disabled={busy === 'notifications'}
            className="rounded border bg-foreground px-3 py-2 text-sm text-background disabled:opacity-50"
          >
            {busy === 'notifications' ? 'Saving…' : 'Save notification preferences'}
          </button>
        </div>
      </fieldset>

      {isOwner && (
        <div className="rounded border p-4">
          <h3 className="font-bold text-lg">WhatsApp Business Platform</h3>
          <p className="text-sm text-muted-foreground mt-1">
            Official Meta Cloud API only. The access token is encrypted at rest and is never shown
            again. Requires an approved Meta app, business account and message templates.
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            Current status: {whatsapp?.isActive ? 'Active' : 'Not configured'} · Phone number ID:{' '}
            {whatsapp?.phoneNumberId || '—'}
          </p>
          <div className="grid gap-3 md:grid-cols-2 mt-4">
            <label className="flex flex-col gap-1 text-sm">
              <span>Phone number ID</span>
              <input
                className="rounded border bg-background px-3 py-2"
                value={wa.phoneNumberId}
                onChange={(e) => setWa((p) => ({ ...p, phoneNumberId: e.target.value }))}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span>WhatsApp Business Account ID</span>
              <input
                className="rounded border bg-background px-3 py-2"
                value={wa.businessAccountId}
                onChange={(e) => setWa((p) => ({ ...p, businessAccountId: e.target.value }))}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span>Display phone number</span>
              <input
                className="rounded border bg-background px-3 py-2"
                value={wa.displayPhoneNumber}
                onChange={(e) => setWa((p) => ({ ...p, displayPhoneNumber: e.target.value }))}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm md:col-span-2">
              <span>Access token (write-only)</span>
              <input
                type="password"
                autoComplete="off"
                className="rounded border bg-background px-3 py-2"
                value={wa.accessToken}
                onChange={(e) => setWa((p) => ({ ...p, accessToken: e.target.value }))}
                placeholder={whatsapp?.isActive ? 'Leave blank only if re-saving other fields requires it' : ''}
              />
            </label>
          </div>
          <div className="flex gap-2 mt-4">
            <button
              type="button"
              onClick={saveWhatsApp}
              disabled={busy === 'whatsapp' || !wa.phoneNumberId || !wa.accessToken.trim()}
              className="rounded border bg-foreground px-3 py-2 text-sm text-background disabled:opacity-50"
            >
              {busy === 'whatsapp' ? 'Saving…' : 'Save and enable WhatsApp'}
            </button>
            {whatsapp?.isActive && (
              <button
                type="button"
                onClick={disableWhatsApp}
                disabled={busy === 'whatsapp'}
                className="rounded border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
              >
                Disable
              </button>
            )}
          </div>
        </div>
      )}

      {message && <p className="text-sm text-muted-foreground">{message}</p>}
    </div>
  )
}
