'use client'

import { useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { Building2, Clock, Globe, Loader2, Sparkles } from 'lucide-react'
import { onCompleteOnboarding } from '@/actions/onboarding'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PLANS, TRIAL_DAYS } from '@/lib/plans'

const COMMON = ['Asia/Karachi', 'Asia/Dubai', 'Asia/Riyadh', 'Asia/Kolkata', 'Europe/London', 'America/New_York', 'UTC']

const DEFAULT_TZ = 'Asia/Karachi'

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TZ
  } catch {
    return DEFAULT_TZ
  }
}
const noSubscribe = () => () => {}

function timezoneOptions(current: string): string[] {
  let all: string[] = []
  try {
    all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []
  } catch {
    all = []
  }
  return [...new Set([current, ...COMMON, ...all])]
}

const FIELD_ERRORS: Record<string, string> = {
  companyName: 'Enter your company name (2 to 120 characters).',
  website: 'Enter your website like example.com.',
  timezone: 'Choose a time zone.',
}

export function OnboardingForm({ firstName }: { firstName: string }) {
  const router = useRouter()
  // The server renders Pakistan time; the browser's own zone replaces it after
  // hydration unless the person picked one.
  const detected = useSyncExternalStore(noSubscribe, browserTimezone, () => DEFAULT_TZ)
  const [picked, setTimezone] = useState<string | null>(null)
  const timezone = picked ?? detected
  const zones = timezoneOptions(timezone)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trial = PLANS.TRIAL.limits

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setSaving(true)
    setError(null)
    const res = await onCompleteOnboarding({
      companyName: String(form.get('companyName') ?? ''),
      website: String(form.get('website') ?? ''),
      timezone,
    })
    if (res.ok) {
      router.replace('/dashboard?welcome=1')
      router.refresh()
      return
    }
    setSaving(false)
    const field = !res.ok && 'issues' in res ? res.issues?.[0]?.path : undefined
    setError((field && FIELD_ERRORS[field]) || (res.error === 'Domain already exists' ? 'You already added this website.' : 'Could not set up your workspace. Try again.'))
  }

  return (
    <div className="w-full max-w-lg">
      <div className="mb-6 text-center">
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <Sparkles className="size-5" aria-hidden />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Welcome{firstName ? `, ${firstName}` : ''}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Tell us about your agency. Your {TRIAL_DAYS}-day free trial starts now, no payment needed.
        </p>
      </div>

      <form onSubmit={submit} className="space-y-5 rounded-2xl border bg-card p-6 shadow-sm">
        <div className="space-y-2">
          <Label htmlFor="companyName" className="flex items-center gap-2">
            <Building2 className="size-4 text-muted-foreground" aria-hidden /> Company name
          </Label>
          <Input id="companyName" name="companyName" placeholder="e.g. Skyline Estates" required minLength={2} maxLength={120} autoFocus />
        </div>

        <div className="space-y-2">
          <Label htmlFor="website" className="flex items-center gap-2">
            <Globe className="size-4 text-muted-foreground" aria-hidden /> Website
          </Label>
          <Input id="website" name="website" placeholder="example.com" required inputMode="url" autoComplete="url" />
          <p className="text-xs text-muted-foreground">The site where the chat widget will run. You can add more websites later.</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="timezone" className="flex items-center gap-2">
            <Clock className="size-4 text-muted-foreground" aria-hidden /> Time zone
          </Label>
          <select
            id="timezone"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {zones.map((tz) => (
              <option key={tz} value={tz}>
                {tz.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">Used for office hours, visit bookings and reports.</p>
        </div>

        {error && (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <Button type="submit" className="w-full" disabled={saving}>
          {saving && <Loader2 className="size-4 animate-spin" aria-hidden />}
          {saving ? 'Setting up…' : 'Create my workspace'}
        </Button>
      </form>

      <p className="mt-4 text-center text-xs text-muted-foreground">
        The trial includes the AI sales agent, follow-ups and CRM sync, up to {trial.websites} websites and {trial.seats} team members.
      </p>
    </div>
  )
}
