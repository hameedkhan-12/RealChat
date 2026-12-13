'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Reply, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { onGetWhatsAppComposer, onOwnerSendMessage } from '@/actions/conversation'
import { buildTemplateSend, type TemplateNeeds, type TemplateParams } from '@/lib/whatsapp/templates'
import { INTERACTIVE_LIMITS } from '@/lib/whatsapp/content'

type Mode = 'text' | 'template' | 'buttons' | 'media'

type ComposerTemplate = {
  id: string
  name: string
  language: string
  category: string
  parameterFormat: string
  components: unknown
  needs: TemplateNeeds
}

type ComposerData = { window: { open: boolean; closesAt: string | Date | null }; templates: ComposerTemplate[] }

type Props = {
  conversationId: string
  domainId: string
  disabled?: boolean
  channel?: 'WIDGET' | 'WHATSAPP'
  /** Message being quoted (WhatsApp). */
  replyTo?: { id: string; message: string } | null
  onClearReply?: () => void
  /** Called after the server confirms the message. Lets the transcript
   *  reconcile even when Pusher is unavailable. */
  onSent?: () => void
}

const field = 'rounded border bg-background px-2 py-1.5 text-sm'
const MODES: Array<{ mode: Mode; label: string }> = [
  { mode: 'text', label: 'Text' },
  { mode: 'template', label: 'Template' },
  { mode: 'buttons', label: 'Buttons' },
  { mode: 'media', label: 'Media link' },
]

export function MessageComposer({
  conversationId,
  domainId,
  disabled = false,
  channel = 'WIDGET',
  replyTo = null,
  onClearReply,
  onSent,
}: Props) {
  const isWhatsApp = channel === 'WHATSAPP'
  const [mode, setMode] = useState<Mode>('text')
  const [content, setContent] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [composer, setComposer] = useState<ComposerData | null>(null)

  // Template mode
  const [templateId, setTemplateId] = useState('')
  const [params, setParams] = useState<TemplateParams>({})
  // Buttons mode
  const [buttons, setButtons] = useState<string[]>(['', ''])
  // Media mode
  const [media, setMedia] = useState({ kind: 'image', link: '', filename: '' })

  const loadComposer = useCallback(() => {
    if (!isWhatsApp) return () => {}
    let live = true
    onGetWhatsAppComposer(conversationId).then((res) => {
      if (live && res?.ok) setComposer(res.data as ComposerData)
    })
    return () => {
      live = false
    }
  }, [conversationId, isWhatsApp])

  useEffect(() => loadComposer(), [loadComposer])

  // Outside the 24h window WhatsApp only accepts approved templates.
  const windowClosed = isWhatsApp && composer !== null && !composer.window.open
  const activeMode: Mode = windowClosed ? 'template' : mode
  const template = composer?.templates.find((t) => t.id === templateId) ?? null
  const preview = useMemo(() => (template ? buildTemplateSend(template, params) : null), [template, params])

  const reset = () => {
    setContent('')
    setParams({})
    setButtons(['', ''])
    setMedia({ kind: 'image', link: '', filename: '' })
  }

  const build = (): { text: string; whatsapp?: unknown } | string => {
    const text = content.trim()
    switch (activeMode) {
      case 'text':
        return text ? { text } : 'Type a message'
      case 'template':
        if (!template) return 'Choose a template'
        if (!preview?.ok) return preview?.missing?.length ? `Fill in: ${preview.missing.join(', ')}` : 'Template not sendable'
        return { text: '', whatsapp: { type: 'template', templateId: template.id, params } }
      case 'buttons': {
        const titles = buttons.map((b) => b.trim()).filter(Boolean)
        if (!text) return 'Type the message above the buttons'
        if (!titles.length) return 'Add at least one button'
        return {
          text: '',
          whatsapp: {
            type: 'interactive',
            interactive: { kind: 'buttons', body: text, buttons: titles.map((title, i) => ({ id: `btn_${i + 1}`, title })) },
          },
        }
      }
      case 'media':
        if (!/^https:\/\//i.test(media.link.trim())) return 'Paste an https link to the file'
        return {
          text: '',
          whatsapp: {
            type: 'media',
            kind: media.kind,
            link: media.link.trim(),
            ...(text && media.kind !== 'audio' ? { caption: text } : {}),
            ...(media.kind === 'document' && media.filename.trim() ? { filename: media.filename.trim() } : {}),
          },
        }
    }
  }

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const built = build()
    if (typeof built === 'string') {
      setError(built)
      return
    }
    setSending(true)
    setError(null)
    try {
      const res = await onOwnerSendMessage(domainId, conversationId, built.text, {
        ...(built.whatsapp ? { whatsapp: built.whatsapp } : {}),
        ...(replyTo ? { replyToMessageId: replyTo.id } : {}),
      })
      if (res?.ok) {
        const wa = (res.data as { whatsapp?: { accepted: boolean; error?: string } }).whatsapp
        if (wa && !wa.accepted) setError(`WhatsApp did not accept it: ${wa.error ?? 'unknown error'}`)
        reset()
        onSent?.()
        loadComposer()
      } else {
        setError(res?.error || 'Failed to send message')
      }
    } catch {
      setError('Failed to send message')
    } finally {
      setSending(false)
    }
  }

  const setBody = (key: string, value: string) => setParams((p) => ({ ...p, body: { ...p.body, [key]: value } }))
  const busy = disabled || sending

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2 border-t bg-muted/50 p-3">
      {replyTo && (
        <div className="flex items-center gap-2 rounded border-l-2 border-primary bg-background px-2 py-1 text-xs">
          <Reply className="h-3 w-3 shrink-0" aria-hidden />
          <span className="line-clamp-1 flex-1">{replyTo.message}</span>
          <button type="button" aria-label="Cancel reply" onClick={onClearReply}>
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {isWhatsApp && (
        <div className="flex flex-wrap items-center gap-1 text-xs" role="tablist" aria-label="Message type">
          {MODES.map(({ mode: m, label }) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={activeMode === m}
              disabled={windowClosed && m !== 'template'}
              onClick={() => setMode(m)}
              className={`rounded px-2 py-1 disabled:opacity-40 ${activeMode === m ? 'bg-foreground text-background' : 'hover:bg-muted'}`}
            >
              {label}
            </button>
          ))}
          {windowClosed && (
            <span className="ml-2 text-amber-700 dark:text-amber-300">
              24-hour window closed: only approved templates can be sent.
            </span>
          )}
        </div>
      )}

      {activeMode === 'template' && (
        <div className="flex flex-col gap-2">
          <select
            className={field}
            value={templateId}
            onChange={(e) => {
              setTemplateId(e.target.value)
              setParams({})
            }}
            aria-label="Template"
          >
            <option value="">{composer?.templates.length ? 'Choose an approved template' : 'No approved templates (sync in Settings)'}</option>
            {composer?.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.language} · {t.category.toLowerCase()}
              </option>
            ))}
          </select>
          {template && (
            <div className="grid gap-2 md:grid-cols-2">
              {template.needs.header.kind === 'text' && (
                <Input
                  placeholder="Header text"
                  className={field}
                  value={params.header?.text ?? ''}
                  onChange={(e) => setParams((p) => ({ ...p, header: { text: e.target.value } }))}
                />
              )}
              {template.needs.header.kind === 'media' && (
                <Input
                  placeholder={`${template.needs.header.format.toLowerCase()} https link`}
                  className={field}
                  value={params.header?.mediaLink ?? ''}
                  onChange={(e) => setParams((p) => ({ ...p, header: { ...p.header, mediaLink: e.target.value } }))}
                />
              )}
              {template.needs.body.map((key) => (
                <Input
                  key={key}
                  placeholder={`{{${key}}}`}
                  aria-label={`Variable ${key}`}
                  className={field}
                  value={params.body?.[key] ?? ''}
                  onChange={(e) => setBody(key, e.target.value)}
                />
              ))}
              {template.needs.buttons.map((b) => (
                <Input
                  key={b.index}
                  placeholder={b.type === 'URL' ? `Button ${b.index + 1} URL suffix` : `Button ${b.index + 1} code`}
                  className={field}
                  value={params.buttons?.[String(b.index)] ?? ''}
                  onChange={(e) =>
                    setParams((p) => ({ ...p, buttons: { ...p.buttons, [String(b.index)]: e.target.value } }))
                  }
                />
              ))}
              {template.needs.header.kind === 'unsupported' && (
                <p className="text-xs text-destructive">This template&apos;s header type cannot be sent from the inbox.</p>
              )}
            </div>
          )}
          {preview?.ok && (
            <p className="whitespace-pre-wrap rounded bg-background p-2 text-xs text-muted-foreground">{preview.text}</p>
          )}
        </div>
      )}

      {activeMode === 'media' && (
        <div className="grid gap-2 md:grid-cols-3">
          <select
            className={field}
            value={media.kind}
            aria-label="Media type"
            onChange={(e) => setMedia((m) => ({ ...m, kind: e.target.value }))}
          >
            <option value="image">Image</option>
            <option value="video">Video</option>
            <option value="audio">Audio</option>
            <option value="document">Document</option>
          </select>
          <Input
            className={`${field} md:col-span-2`}
            placeholder="https://… link to the file"
            value={media.link}
            onChange={(e) => setMedia((m) => ({ ...m, link: e.target.value }))}
          />
          {media.kind === 'document' && (
            <Input
              className={`${field} md:col-span-3`}
              placeholder="File name shown to the customer"
              value={media.filename}
              onChange={(e) => setMedia((m) => ({ ...m, filename: e.target.value }))}
            />
          )}
        </div>
      )}

      {activeMode === 'buttons' && (
        <div className="flex flex-wrap gap-2">
          {buttons.map((title, i) => (
            <Input
              key={i}
              className={`${field} w-40`}
              maxLength={INTERACTIVE_LIMITS.buttonTitleMaxLength}
              placeholder={`Button ${i + 1}`}
              value={title}
              onChange={(e) => setButtons((b) => b.map((v, j) => (j === i ? e.target.value : v)))}
            />
          ))}
          {buttons.length < INTERACTIVE_LIMITS.maxButtons && (
            <button type="button" className="text-xs underline" onClick={() => setButtons((b) => [...b, ''])}>
              Add button
            </button>
          )}
        </div>
      )}

      <div className="flex items-center gap-2">
        {activeMode !== 'template' && (
          <Input
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={
              activeMode === 'media'
                ? 'Caption (optional)'
                : activeMode === 'buttons'
                  ? 'Message above the buttons'
                  : 'Type your reply as agent...'
            }
            disabled={busy}
            className="flex-1 rounded border px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-blue-500"
          />
        )}
        <Button type="submit" disabled={busy} className="ml-auto px-4 py-1.5 text-sm">
          {sending ? 'Sending...' : 'Send'}
        </Button>
      </div>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </form>
  )
}
