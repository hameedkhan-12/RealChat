'use client'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { onGetEmbedConfig, onUpdateDomainSettings } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { useCurrentWebsite } from '@/components/shell/website-context'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

type EmbedConfig = { embedScript?: string; chatbotUrl?: string; allowedOrigins?: string[]; timezone?: string }

function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    await navigator.clipboard.writeText(value)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="flex gap-2">
      <input readOnly value={value} aria-label={label} className="h-10 min-w-0 flex-1 rounded-lg border bg-muted/50 px-3 font-mono text-xs" onFocus={(e) => e.target.select()} />
      <Button type="button" variant="outline" onClick={copy} className="h-10 gap-2">
        {copied ? <Check className="size-4 text-emerald-600" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

function Step({ n, title, description, children }: { n: number; title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-5 shadow-xs md:p-6">
      <div className="mb-4 flex gap-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold text-primary">{n}</span>
        <div>
          <h2 className="font-semibold">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
    </section>
  )
}

const EmbedPage = () => {
  const { current } = useCurrentWebsite()
  const domainId = current?.id ?? ''
  const [config, setConfig] = useState<EmbedConfig | null>(null)
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const [allowedOrigins, setAllowedOrigins] = useState('')
  const [timezone, setTimezone] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!domainId) return
    let cancelled = false
    onGetEmbedConfig(domainId)
      .then((res) => {
        if (cancelled || !res?.ok) return
        const data = res.data as EmbedConfig
        setConfig(data)
        setAllowedOrigins((data.allowedOrigins ?? []).join('\n'))
        setTimezone(data.timezone || 'UTC')
      })
      .finally(() => !cancelled && setLoadedFor(domainId))
    return () => {
      cancelled = true
    }
  }, [domainId])

  const onSave = async () => {
    setSaving(true)
    const origins = allowedOrigins.split(/[\n,]/).map((o) => o.trim()).filter(Boolean)
    const res = await onUpdateDomainSettings(domainId, origins, timezone)
    setSaving(false)
    if (res?.ok) {
      setConfig((prev) => ({ ...prev, allowedOrigins: origins }))
      toast.success('Widget settings saved')
    } else {
      toast.error('Could not save. Check the values and try again.')
    }
  }

  if (!current) return <PageContainer><NoWebsite /></PageContainer>

  return (
    <PageContainer className="max-w-4xl">
      {loadedFor !== domainId ? (
        <div className="space-y-4">
          <Skeleton className="h-36 w-full rounded-xl" />
          <Skeleton className="h-56 w-full rounded-xl" />
        </div>
      ) : (
        <>
          <Step n={1} title="Add the widget to your website" description={`Paste this before the closing </body> tag on every page of ${current.name}.`}>
            <CopyField value={config?.embedScript ?? ''} label="Embed code" />
          </Step>

          <Step n={2} title="Choose where it may load" description="Only these websites can show the widget. Leave empty while testing to allow all.">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="origins" className="block text-sm font-medium">Allowed websites, one per line</label>
                <textarea
                  id="origins"
                  value={allowedOrigins}
                  onChange={(e) => setAllowedOrigins(e.target.value)}
                  rows={4}
                  placeholder={`https://${current.name}`}
                  className="w-full rounded-lg border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="timezone" className="block text-sm font-medium">Time zone</label>
                <input
                  id="timezone"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  placeholder="Asia/Karachi"
                  className="block h-10 w-full rounded-lg border bg-background px-3 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 md:w-72"
                />
                <p className="text-xs text-muted-foreground">Used for office hours, visit times and the daily summary.</p>
              </div>
              <Button type="button" onClick={onSave} disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </Step>

          <Step n={3} title="Or share a direct link" description="A full-page chat you can send on WhatsApp, SMS or social media.">
            <div className="space-y-2">
              <CopyField value={config?.chatbotUrl ?? ''} label="Direct chat link" />
              {config?.chatbotUrl && (
                <a href={config.chatbotUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                  Open the chat <ExternalLink className="size-3.5" aria-hidden />
                </a>
              )}
            </div>
          </Step>
        </>
      )}
    </PageContainer>
  )
}

export default EmbedPage
