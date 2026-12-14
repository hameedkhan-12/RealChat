'use client'

import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { onPreviewAiAgent } from '@/actions/ai-agent'

type Trace = { name: string; input: unknown; result: string; isError: boolean }
type Turn = { role: 'user' | 'assistant'; text: string; trace?: Trace[]; note?: string }

const TOOL_LABELS: Record<string, string> = {
  search_knowledge: 'Searched your knowledge',
  list_projects: 'Listed your projects',
  save_lead_details: 'Would save lead details',
  find_visit_slots: 'Looked up visit times',
  book_visit: 'Would book a visit',
  handoff_to_human: 'Would hand off to your team',
}

const FAILURES: Record<string, string> = {
  refusal: 'The model declined to answer this message.',
  max_tokens: 'The reply was too long and was cut off.',
  max_steps: 'The agent used too many steps without replying.',
  no_reply: 'The agent returned no reply.',
  error: 'The AI provider failed. Try again.',
}

const EXAMPLES = ['DHA mein 2 crore tak apartment chahiye', 'What payment plans do you have?', 'Kal site visit ho sakti hai?']

type Props = { domainId: string; instructions: string | null; configured: boolean }

/** Owner-only test chat: real prompt, tools and knowledge; writes simulated. */
export function AiAgentTestChat({ domainId, instructions, configured }: Props) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [channel, setChannel] = useState<'WIDGET' | 'WHATSAPP'>('WIDGET')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

  const send = async (text: string) => {
    const content = text.trim()
    if (!content || pending) return
    const next: Turn[] = [...turns, { role: 'user', text: content }]
    setTurns(next)
    setDraft('')
    setPending(true)
    setError(null)
    const res = await onPreviewAiAgent(domainId, {
      channel,
      instructions,
      // Only replies that were actually given go back as context.
      messages: next.filter((t) => t.text).map(({ role, text }) => ({ role, text })),
    })
    setPending(false)
    if (!res.ok) {
      setError(res.error === 'RATE_LIMITED' ? 'Too many test messages. Wait a minute.' : 'The test chat failed. Try again.')
      return
    }
    const r = res.data
    if (r.status === 'unavailable') {
      setError('The AI provider is not set up on the server yet.')
      return
    }
    setTurns([
      ...next,
      r.status === 'replied'
        ? { role: 'assistant', text: r.reply, trace: r.trace, note: r.handedOff ? 'Handed to your team (simulated)' : undefined }
        : { role: 'assistant', text: '', trace: r.trace, note: FAILURES[r.reason] ?? 'No reply.' },
    ])
    requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: 'nearest' }))
  }

  if (!configured) return null

  return (
    <div className="flex flex-col gap-3 rounded-md border p-4" aria-labelledby="ai-test-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 id="ai-test-title" className="font-semibold">Test chat</h4>
          <p className="text-xs text-muted-foreground">
            Chat as a visitor. Uses your knowledge, projects, hours and the instructions above (even unsaved). Nothing is
            saved, booked or sent to your team. Works while the agent is off.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="ai-test-channel" className="text-xs">As</Label>
          <select
            id="ai-test-channel"
            className="rounded-md border bg-background px-2 py-1 text-sm"
            value={channel}
            onChange={(e) => setChannel(e.target.value as 'WIDGET' | 'WHATSAPP')}
          >
            <option value="WIDGET">Website chat</option>
            <option value="WHATSAPP">WhatsApp</option>
          </select>
          <Button type="button" variant="outline" size="sm" onClick={() => setTurns([])} disabled={pending || !turns.length}>
            Clear
          </Button>
        </div>
      </div>

      <div className="flex max-h-[28rem] min-h-40 flex-col gap-3 overflow-y-auto rounded-md bg-muted/40 p-3" aria-live="polite">
        {!turns.length && (
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((e) => (
              <Button key={e} type="button" variant="secondary" size="sm" onClick={() => void send(e)}>
                {e}
              </Button>
            ))}
          </div>
        )}
        {turns.map((t, i) =>
          t.role === 'user' ? (
            <p key={i} className="ml-auto max-w-[80%] whitespace-pre-wrap rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">
              {t.text}
            </p>
          ) : (
            <div key={i} className="flex max-w-[85%] flex-col gap-1">
              {!!t.trace?.length && (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">
                    {t.trace.map((s) => TOOL_LABELS[s.name] ?? s.name).join(' · ')}
                  </summary>
                  <ul className="mt-1 flex flex-col gap-1">
                    {t.trace.map((s, j) => (
                      <li key={j} className="rounded border bg-background p-2">
                        <div className={s.isError ? 'text-destructive' : ''}>{s.name}</div>
                        <pre className="whitespace-pre-wrap break-all">{JSON.stringify(s.input)}</pre>
                        <pre className="whitespace-pre-wrap break-all opacity-70">{s.result}</pre>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {t.text && <p className="whitespace-pre-wrap rounded-lg bg-background px-3 py-2 text-sm shadow-sm">{t.text}</p>}
              {t.note && <p className="text-xs text-muted-foreground">{t.note}</p>}
            </div>
          )
        )}
        {pending && <p className="text-xs text-muted-foreground">The agent is replying…</p>}
        <div ref={endRef} />
      </div>

      {/* Not a <form>: this sits inside the settings form, and forms cannot nest. */}
      <div className="flex gap-2">
        <Input
          aria-label="Test message"
          placeholder="Type as a visitor, in Urdu, English or Roman Urdu"
          value={draft}
          maxLength={2000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send(draft)
            }
          }}
          disabled={pending}
        />
        <Button type="button" onClick={() => void send(draft)} disabled={pending || !draft.trim()}>
          Send
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
