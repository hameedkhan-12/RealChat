'use client'

import { useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { onUpdateVisitorOptions, type VisitorOptions } from '@/actions/settings'

type Props = {
  domainId: string
  canEdit: boolean
  initial: VisitorOptions
}

const TOGGLES: { key: 'startMenuEnabled' | 'bookingEnabled' | 'handoffEnabled'; label: string; help: string }[] = [
  {
    key: 'startMenuEnabled',
    label: 'Start with a choice',
    help: 'Visitors pick "Find a property", "Book a visit" or "Talk to a person" before any questions.',
  },
  { key: 'bookingEnabled', label: 'Appointment booking', help: 'Visitors can book a visit in your working hours.' },
  {
    key: 'handoffEnabled',
    label: 'Talk to a person',
    help: 'Visitors can ask for your sales team. Out of hours they can leave a number for a callback.',
  },
]

export function VisitorOptionsSettings({ domainId, canEdit, initial }: Props) {
  const [values, setValues] = useState<VisitorOptions>(initial)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const save = async () => {
    setSaving(true)
    setMessage(null)
    const res = await onUpdateVisitorOptions(domainId, values)
    setSaving(false)
    setMessage(res.ok ? 'Visitor options saved.' : 'Could not save visitor options.')
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="visitor-options-title">
      <div>
        <h3 id="visitor-options-title" className="text-lg font-semibold">Visitor options</h3>
        <p className="text-sm text-muted-foreground">What website visitors can do in the chat.</p>
      </div>
      {TOGGLES.map((t) => (
        <div key={t.key} className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor={`vo-${t.key}`}>{t.label}</Label>
            <p className="text-xs text-muted-foreground">{t.help}</p>
          </div>
          <Switch
            id={`vo-${t.key}`}
            checked={values[t.key]}
            disabled={!canEdit}
            onCheckedChange={(checked) => setValues((v) => ({ ...v, [t.key]: checked }))}
          />
        </div>
      ))}
      <div className="flex flex-col gap-1">
        <Label htmlFor="vo-offline">Out-of-hours message</Label>
        <Textarea
          id="vo-offline"
          maxLength={500}
          disabled={!canEdit}
          placeholder="Our team is away right now. Leave your number and we'll call you back, or book a visit."
          value={values.offlineMessage ?? ''}
          onChange={(e) => setValues((v) => ({ ...v, offlineMessage: e.target.value }))}
        />
        <p className="text-xs text-muted-foreground">
          Shown when a visitor asks for a person outside your working hours (set under Availability).
        </p>
      </div>
      {canEdit && (
        <div className="flex items-center gap-3">
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save visitor options'}
          </Button>
          {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
        </div>
      )}
    </section>
  )
}
