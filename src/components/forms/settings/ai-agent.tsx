'use client'

import { useEffect, useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { AiAgentTestChat } from './ai-agent-test-chat'
import { onGetAiAgentSettings, onUpdateAiAgentSettings, type AiAgentOverview } from '@/actions/ai-agent'
import { planErrorText } from '@/lib/plans'

type Props = { domainId: string; canEdit: boolean }

const fmt = new Intl.NumberFormat('en')

export function AiAgentSettings({ domainId, canEdit }: Props) {
  const [data, setData] = useState<AiAgentOverview | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void onGetAiAgentSettings(domainId).then((res) => {
      if (!live) return
      if (res.ok) setData(res.data)
      else setLoadError(true)
    })
    return () => {
      live = false
    }
  }, [domainId])

  if (loadError) return <p className="text-sm text-muted-foreground">Could not load the AI sales agent settings.</p>
  if (!data) return <p className="text-sm text-muted-foreground">Loading AI sales agent…</p>

  const used = data.usage.replies + data.usage.handoffs
  const save = async () => {
    setSaving(true)
    setMessage(null)
    const res = await onUpdateAiAgentSettings(domainId, {
      enabled: data.enabled,
      monthlyReplyLimit: data.monthlyReplyLimit,
      instructions: data.instructions,
    })
    setSaving(false)
    setMessage(res.ok ? 'AI sales agent saved.' : (planErrorText(res.error) ?? 'Could not save the AI sales agent.'))
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="ai-agent-title">
      <div>
        <h3 id="ai-agent-title" className="text-lg font-semibold">AI sales agent</h3>
        <p className="text-sm text-muted-foreground">
          Answers visitors on the website and WhatsApp in Urdu, English or Roman Urdu, using only your knowledge and
          projects. It collects their needs and contact details, books visits and hands the chat to your team when needed.
        </p>
      </div>
      <div className="rounded-md border p-3" aria-labelledby="ai-golive-title">
        <h4 id="ai-golive-title" className="text-sm font-semibold">
          Go-live checklist ({data.checks.filter((c) => c.done).length}/{data.checks.length})
        </h4>
        <ul className="mt-2 flex flex-col gap-1.5 text-sm">
          {data.checks.map((c) => (
            <li key={c.key} className="flex gap-2">
              <span aria-hidden className={c.done ? 'text-green-600' : c.required ? 'text-destructive' : 'text-muted-foreground'}>
                {c.done ? '✓' : c.required ? '!' : '○'}
              </span>
              <span>
                <span className={c.done ? '' : 'font-medium'}>{c.label}</span>
                <span className="sr-only">{c.done ? ' (done)' : c.required ? ' (required)' : ' (recommended)'}</span>
                {!c.done && <span className="block text-xs text-muted-foreground">{c.hint}</span>}
              </span>
            </li>
          ))}
        </ul>
      </div>
      {!data.configured && (
        <p role="note" className="text-sm rounded-md border p-3">
          The AI provider is not set up on the server yet (ANTHROPIC_API_KEY). Until it is, the chat keeps the
          knowledge-only answers.
        </p>
      )}
      <div className="flex items-start justify-between gap-4">
        <div>
          <Label htmlFor="ai-enabled">Turn on the AI sales agent</Label>
          <p className="text-xs text-muted-foreground">
            On WhatsApp, new conversations go to the agent first instead of waiting for your team.
          </p>
        </div>
        <Switch
          id="ai-enabled"
          checked={data.enabled}
          disabled={!canEdit}
          onCheckedChange={(enabled) => setData({ ...data, enabled })}
        />
      </div>
      <div className="flex flex-col gap-1 max-w-xs">
        <Label htmlFor="ai-limit">Replies per month</Label>
        <Input
          id="ai-limit"
          type="number"
          min={0}
          max={1000000}
          disabled={!canEdit}
          value={data.monthlyReplyLimit}
          onChange={(e) => setData({ ...data, monthlyReplyLimit: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })}
        />
        <p className="text-xs text-muted-foreground">Past the limit, chats fall back to knowledge answers and your team.</p>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="ai-instructions">Instructions for the agent</Label>
        <Textarea
          id="ai-instructions"
          maxLength={2000}
          disabled={!canEdit}
          placeholder="e.g. Push site visits on weekends. Always mention the 3-year instalment plan for Skyline Heights."
          value={data.instructions ?? ''}
          onChange={(e) => setData({ ...data, instructions: e.target.value })}
        />
      </div>
      <dl className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm" aria-label="This month">
        <div>
          <dt className="text-muted-foreground">Replies this month</dt>
          <dd className="font-semibold">
            {fmt.format(used)} / {fmt.format(data.monthlyReplyLimit)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Handed to your team</dt>
          <dd className="font-semibold">{fmt.format(data.usage.handoffs)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Failed</dt>
          <dd className="font-semibold">{fmt.format(data.usage.failures)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Tokens (in / out)</dt>
          <dd className="font-semibold">
            {fmt.format(data.usage.inputTokens + data.usage.cacheReadTokens)} / {fmt.format(data.usage.outputTokens)}
          </dd>
        </div>
      </dl>
      {canEdit && <AiAgentTestChat domainId={domainId} instructions={data.instructions} configured={data.configured} />}
      {canEdit && (
        <div className="flex items-center gap-3">
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save AI sales agent'}
          </Button>
          {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
        </div>
      )}
    </section>
  )
}
