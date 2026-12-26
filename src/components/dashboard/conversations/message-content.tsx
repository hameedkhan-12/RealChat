'use client'

import { FileText, MapPin, Reply, User } from 'lucide-react'
import type { MessageContent } from '@/lib/whatsapp/content'
import { isTranscribed, languageName } from '@/lib/voice-notes'

type Props = {
  roomId: string
  text: string
  content: MessageContent | null
  /** Text of the quoted message, when it is loaded. */
  quotedText?: string | null
}

/** Inbound media is fetched through the authenticated, room-bound proxy. */
function mediaSrc(roomId: string, content: MessageContent): string | null {
  const media = content.media
  if (media?.id) return `/api/whatsapp/media/${encodeURIComponent(media.id)}?roomId=${encodeURIComponent(roomId)}`
  if (media?.link && /^https:\/\//i.test(media.link)) return media.link
  return null
}

function caption(content: MessageContent, text: string) {
  // The plain-text rendering of captionless media is only a label.
  return text && !/^\[(Image|Video|Audio|Voice message|Document|Sticker)\]/.test(text) ? text : null
}

const TRANSCRIPT_FAILURES: Record<string, string> = {
  NO_SPEECH: 'No speech was heard in this voice note.',
  TOO_LONG: 'This recording is too long to transcribe.',
}

/** What the buyer said, under the player. Urdu reads right to left. */
function VoiceTranscriptView({ content, fallback }: { content: MessageContent; fallback: string | null }) {
  const transcript = content.transcript
  if (isTranscribed(transcript)) {
    const language = languageName(transcript.language)
    return (
      <div className="flex flex-col gap-0.5">
        <span className="text-[10px] uppercase tracking-wide opacity-60">
          Transcript{language ? ` · ${language}` : ''} · may have errors
        </span>
        <p dir="auto" className="whitespace-pre-wrap break-words">
          {transcript.text}
        </p>
      </div>
    )
  }
  if (transcript?.status === 'failed') {
    return (
      <span className="text-xs italic opacity-70">
        {TRANSCRIPT_FAILURES[transcript.reason] ?? "Couldn't transcribe this voice note. Play it to listen."}
      </span>
    )
  }
  return fallback ? <span>{fallback}</span> : null
}

/**
 * Renders a message by its WhatsApp kind. Anything unknown falls back to the
 * plain text every message carries, so old messages render as before.
 */
export function MessageContentView({ roomId, text, content, quotedText }: Props) {
  const quote = content?.contextMessageId ? (
    <div className="mb-1 flex items-start gap-1 border-l-2 border-current/40 pl-2 text-xs opacity-70">
      <Reply className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
      <span className="line-clamp-2">{quotedText ?? 'Earlier message'}</span>
    </div>
  ) : null

  if (!content) return <span className="whitespace-pre-wrap break-words">{text}</span>
  const src = mediaSrc(roomId, content)
  const body = caption(content, text)

  switch (content.kind) {
    case 'image':
    case 'sticker':
      return (
        <div className="flex flex-col gap-1">
          {quote}
          {src ? (
            <a href={src} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element -- authenticated proxy, not optimizable */}
              <img
                src={src}
                alt={body ?? (content.kind === 'sticker' ? 'Sticker' : 'Image')}
                loading="lazy"
                className={content.kind === 'sticker' ? 'h-24 w-24 object-contain' : 'max-h-72 max-w-full rounded'}
              />
            </a>
          ) : (
            <span>{text}</span>
          )}
          {body && content.kind === 'image' && <span className="whitespace-pre-wrap break-words">{body}</span>}
        </div>
      )
    case 'video':
      return (
        <div className="flex flex-col gap-1">
          {quote}
          {src ? <video src={src} controls preload="metadata" className="max-h-72 max-w-full rounded" /> : <span>{text}</span>}
          {body && <span className="whitespace-pre-wrap break-words">{body}</span>}
        </div>
      )
    case 'audio':
      return (
        <div className="flex flex-col gap-1">
          {quote}
          <span className="text-xs opacity-70">{content.media?.voice ? 'Voice message' : 'Audio'}</span>
          {src ? <audio src={src} controls preload="none" className="max-w-full" /> : null}
          <VoiceTranscriptView content={content} fallback={src ? null : text} />
        </div>
      )
    case 'document':
      return (
        <div className="flex flex-col gap-1">
          {quote}
          {src ? (
            <a href={src} className="flex items-center gap-2 underline" target="_blank" rel="noreferrer">
              <FileText className="h-4 w-4" aria-hidden />
              {content.media?.filename ?? 'Document'}
            </a>
          ) : (
            <span>{text}</span>
          )}
          {body && !body.startsWith('[Document]') && <span className="whitespace-pre-wrap break-words">{body}</span>}
        </div>
      )
    case 'location': {
      const loc = content.location
      const href = loc ? `https://www.google.com/maps?q=${loc.latitude},${loc.longitude}` : null
      return (
        <div className="flex flex-col gap-1">
          {quote}
          <a href={href ?? undefined} target="_blank" rel="noreferrer" className="flex items-center gap-2 underline">
            <MapPin className="h-4 w-4" aria-hidden />
            {loc?.name ?? loc?.address ?? 'Shared location'}
          </a>
          {loc?.address && loc.name && <span className="text-xs opacity-70">{loc.address}</span>}
        </div>
      )
    }
    case 'contacts':
      return (
        <div className="flex flex-col gap-1">
          {quote}
          {(content.contacts ?? []).map((c, i) => (
            <div key={i} className="flex items-center gap-2">
              <User className="h-4 w-4" aria-hidden />
              <span>
                {c.name}
                {c.phones.length > 0 && <span className="ml-1 text-xs opacity-70">{c.phones.join(', ')}</span>}
              </span>
            </div>
          ))}
        </div>
      )
    case 'interactive_reply':
    case 'button_reply':
      return (
        <div className="flex flex-col gap-1">
          {quote}
          <span className="w-fit rounded-full border border-current/30 px-2 py-0.5 text-xs">Tapped</span>
          <span className="whitespace-pre-wrap break-words font-medium">{text}</span>
        </div>
      )
    case 'template':
      return (
        <div className="flex flex-col gap-1">
          {quote}
          <span className="w-fit rounded bg-black/5 px-1.5 py-0.5 text-[10px] uppercase tracking-wide dark:bg-white/10">
            Template · {content.template?.name}
          </span>
          <span className="whitespace-pre-wrap break-words">{text}</span>
        </div>
      )
    case 'unsupported':
      return <span className="italic opacity-70">{text}</span>
    default:
      return (
        <div className="flex flex-col gap-1">
          {quote}
          <span className="whitespace-pre-wrap break-words">{text}</span>
        </div>
      )
  }
}
