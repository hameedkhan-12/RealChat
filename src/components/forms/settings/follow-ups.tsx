'use client'

import { useEffect, useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { onGetFollowUpSettings, onUpdateFollowUpSettings, type FollowUpOverview } from '@/actions/follow-up-settings'
import { planErrorText } from '@/lib/plans'

type Props = { domainId: string; canEdit: boolean }

const parseDays = (text: string) =>
  text
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number)

export function FollowUpSettings({ domainId, canEdit }: Props) {
  const [data, setData] = useState<FollowUpOverview | null>(null)
  const [days, setDays] = useState('')
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void onGetFollowUpSettings(domainId).then((res) => {
      if (!live) return
      if (res.ok) {
        setData(res.data)
        setDays(res.data.followUpDays.join(', '))
      } else setLoadError(true)
    })
    return () => {
      live = false
    }
  }, [domainId])

  if (loadError) return <p className="text-sm text-muted-foreground">Could not load follow-up settings.</p>
  if (!data) return <p className="text-sm text-muted-foreground">Loading follow-ups…</p>

  const save = async () => {
    const followUpDays = parseDays(days)
    if (!followUpDays.length || followUpDays.some((d) => !Number.isFinite(d) || d <= 0) || followUpDays.some((d, i) => i > 0 && d <= followUpDays[i - 1])) {
      setMessage('Enter 1 to 5 increasing numbers of days, e.g. 1, 3, 7.')
      return
    }
    setSaving(true)
    setMessage(null)
    const res = await onUpdateFollowUpSettings(domainId, {
      followUpsEnabled: data.followUpsEnabled,
      followUpDays,
      visitWhatsAppEnabled: data.visitWhatsAppEnabled,
      dailyDigestEnabled: data.dailyDigestEnabled,
      weeklyReportEnabled: data.weeklyReportEnabled,
      repeatBuyerSameAgent: data.repeatBuyerSameAgent,
    })
    setSaving(false)
    setMessage(
      res.ok
        ? 'Follow-ups saved.'
        : (planErrorText(res.error) ?? 'Could not save. Use 1 to 5 increasing numbers of days, up to 60.')
    )
  }

  const toggle = (key: 'followUpsEnabled' | 'visitWhatsAppEnabled' | 'dailyDigestEnabled' | 'weeklyReportEnabled' | 'repeatBuyerSameAgent', label: string, help: string) => (
    <div className="flex items-start justify-between gap-4">
      <div>
        <Label htmlFor={`fu-${key}`}>{label}</Label>
        <p className="text-xs text-muted-foreground">{help}</p>
      </div>
      <Switch id={`fu-${key}`} checked={data[key] ?? true} disabled={!canEdit} onCheckedChange={(v) => setData({ ...data, [key]: v })} />
    </div>
  )

  return (
    <section className="flex flex-col gap-4" aria-labelledby="follow-ups-title">
      <div>
        <h3 id="follow-ups-title" className="text-lg font-semibold">Follow-ups</h3>
        <p className="text-sm text-muted-foreground">
          Automatic messages to leads and visitors, and a morning summary for your team. Messages to customers go out
          between 10 am and 8 pm office time.
        </p>
      </div>

      {toggle(
        'followUpsEnabled',
        'Follow up with new leads',
        'On WhatsApp when they gave a phone number and a number is connected, otherwise by email. Stops as soon as they reply, book a visit, or the lead moves past Qualified.'
      )}
      <div className="flex flex-col gap-1 max-w-xs">
        <Label htmlFor="fu-days">Send after (days)</Label>
        <Input id="fu-days" value={days} disabled={!canEdit} onChange={(e) => setDays(e.target.value)} placeholder="1, 3, 7" />
        <p className="text-xs text-muted-foreground">
          Days after the lead came in. Applies to new leads. {data.active > 0 && `${data.active} leads are in follow-ups now.`}
        </p>
      </div>
      {toggle(
        'visitWhatsAppEnabled',
        'Visit reminders on WhatsApp',
        'Reminders 24 hours and 1 hour before a visit, and a thank-you after it, go by email and also on WhatsApp.'
      )}
      {toggle(
        'dailyDigestEnabled',
        'Daily leads summary',
        'At 9 am office time: new leads ranked hot to cold, today’s visits, and leads with no activity for 3 days.'
      )}
      {toggle(
        'weeklyReportEnabled',
        'Weekly sales report',
        'Monday at 9 am: last week’s leads, visits and deals compared with the week before, the AI assistant’s work, and each person’s results.'
      )}
      {toggle(
        'repeatBuyerSameAgent',
        'Repeat buyers go to their agent',
        'When someone who is already a lead comes back (same phone or email, on the website or WhatsApp), the new lead goes to the agent who already has them, and that agent gets an email.'
      )}
      {(data.dailyDigestEnabled || data.weeklyReportEnabled) && !data.hasNotificationEmails && (
        <p className="text-xs text-destructive">Add a team email under Notifications to receive the summary.</p>
      )}

      <div className="rounded-md border p-3 text-sm">
        <h4 className="font-semibold">WhatsApp templates</h4>
        <p className="text-xs text-muted-foreground">
          {data.whatsappConnected
            ? 'WhatsApp needs these approved templates in your Meta account (WhatsApp Manager > Message templates, language English). Until a template is approved, that message goes by email only.'
            : 'Connect a WhatsApp number under Communication settings to send these on WhatsApp. Until then they go by email.'}
        </p>
        <ul className="mt-2 flex flex-col gap-2">
          {data.templates.map((t) => (
            <li key={t.name} className="rounded bg-muted/40 p-2">
              <div className="flex flex-wrap items-center gap-2">
                <code className="font-semibold">{t.name}</code>
                <span className="text-xs text-muted-foreground">{t.category} · {t.use}</span>
                <span className={`text-xs ${t.status === 'APPROVED' ? 'text-green-600' : 'text-muted-foreground'}`}>
                  {t.status ? t.status.toLowerCase() : 'not created yet'}
                </span>
              </div>
              <p className="mt-1 text-xs">{t.body}</p>
            </li>
          ))}
        </ul>
      </div>

      {canEdit && (
        <div className="flex items-center gap-3">
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save follow-ups'}
          </Button>
          {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
        </div>
      )}
    </section>
  )
}
