/**
 * Voice notes: the pure rules for which inbound messages get a transcript
 * and how a transcript is written into the message text that search,
 * notifications and the AI agent read. No server imports.
 */
import type { MessageContent, VoiceTranscript } from '@/lib/whatsapp/content'

/** WhatsApp's own ceiling for audio; anything larger is not a voice note. */
export const VOICE_MAX_BYTES = 16 * 1024 * 1024
/** Longest transcript kept; a 10-minute note is well under this. */
export const TRANSCRIPT_MAX_CHARS = 3900
/** Languages buyers in Pakistan and the Gulf speak in voice notes. */
export const VOICE_LANGUAGE_HINTS = ['ur', 'en', 'pa', 'ar'] as const

const MEDIA_ID = /^\d{1,32}$/

/** An inbound audio message from WhatsApp that has no transcript yet. */
export function needsTranscript(content: MessageContent | null | undefined): boolean {
  return Boolean(content && content.kind === 'audio' && content.media?.id && MEDIA_ID.test(content.media.id) && !content.transcript)
}

export function audioLabel(content: Pick<MessageContent, 'media'>): string {
  return content.media?.voice ? '[Voice message]' : '[Audio]'
}

/**
 * The plain text of a transcribed note. The label stays first so the agent
 * and the team know it was spoken, not typed.
 */
export function transcribedText(content: Pick<MessageContent, 'media'>, transcript: string): string {
  const clean = transcript.replace(/\s+/g, ' ').trim().slice(0, TRANSCRIPT_MAX_CHARS)
  return clean ? `${audioLabel(content)} ${clean}` : audioLabel(content)
}

/** The language most of the words were in, from per-token tags. */
export function dominantLanguage(tokens: ReadonlyArray<{ text?: string; language?: string | null }>): string | undefined {
  const weight = new Map<string, number>()
  for (const token of tokens) {
    if (!token.language) continue
    weight.set(token.language, (weight.get(token.language) ?? 0) + (token.text?.trim().length ?? 0))
  }
  let best: string | undefined
  let max = 0
  for (const [language, count] of weight) {
    if (count > max) {
      best = language
      max = count
    }
  }
  return best
}

const LANGUAGE_NAMES: Record<string, string> = {
  ur: 'Urdu',
  en: 'English',
  pa: 'Punjabi',
  ar: 'Arabic',
  ps: 'Pashto',
  sd: 'Sindhi',
  hi: 'Hindi',
}

/** "Urdu" for "ur"; unknown codes are shown as given. */
export function languageName(code: string | undefined): string | undefined {
  if (!code) return undefined
  return LANGUAGE_NAMES[code.toLowerCase()] ?? code
}

export function isTranscribed(transcript: VoiceTranscript | undefined): transcript is Extract<VoiceTranscript, { status: 'done' }> {
  return transcript?.status === 'done'
}
